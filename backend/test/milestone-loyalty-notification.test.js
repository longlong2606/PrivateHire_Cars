const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const fs = require('fs');
const path = require('path');

const db = require('../src/config/db');
const BookingModel = require('../src/models/bookingModel');
const SpecialOfferModel = require('../src/models/specialOfferModel');
const NotificationModel = require('../src/models/notificationModel');
const AccountModel = require('../src/models/accountModel');

describe('Sprint Feature: Milestone Loyalty Vouchers (Every 3 Trips) & Booking Creation Notifications', () => {
  let testCustomer;

  before(async () => {
    const memDb = newDb();
    const { Pool } = memDb.adapters.createPg();
    const pool = new Pool();
    const schemaPath = path.join(__dirname, '../src/database/schema.sql');
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    await pool.query(schemaSql);
    db.query = (sql, params) => pool.query(sql, params);

    testCustomer = await AccountModel.create({
      accountCode: 'ACC-MLS-' + Math.floor(1000 + Math.random() * 9000),
      name: 'Milestone Test User',
      email: 'milestone.test@example.com',
      address: '10 Downing Street, London',
      telephone: '+44 7700 900888',
      passwordHash: 'dummy-hashed-pass',
      mockCardRef: '•••• •••• •••• 4242',
    });
  });

  test('1. Every 3 completed journeys awards a loyalty voucher (£10)', async () => {
    const customerId = testCustomer.id;

    // Clean up test offers & test bookings for this account (child tables before parent tables)
    await db.query("DELETE FROM notifications WHERE account_id = $1", [customerId]);
    await db.query("DELETE FROM bookings WHERE account_id = $1", [customerId]);
    await db.query("DELETE FROM special_offers WHERE account_id = $1", [customerId]);

    // Create 6 completed bookings
    for (let i = 1; i <= 6; i++) {
      await BookingModel.create({
        bookingCode: `BK-TEST-MLS-${i}-${Math.floor(1000 + Math.random() * 9000)}`,
        accountId: customerId,
        pickupAddress: 'London Heathrow Airport Terminal 5',
        dropoffAddress: 'Mayfair, London',
        pickupTime: new Date(),
        passengerName: testCustomer.name,
        passengerPhone: testCustomer.telephone,
        status: 'COMPLETED',
        paymentStatus: 'PAID',
        finalFare: 45.00,
      });
    }

    const completedCount = await BookingModel.countCompletedByCustomer(customerId);
    assert.equal(completedCount, 6, 'Should have exactly 6 completed journeys');

    // Call awardMilestoneLoyaltyOffers (Every 3 completed trips = 1 offer -> floor(6 / 3) = 2)
    const offers = await SpecialOfferModel.awardMilestoneLoyaltyOffers(customerId, testCustomer, { sendEmail: false });
    assert.equal(offers.length, 2, 'Should receive exactly 2 loyalty vouchers for completing 6 journeys');

    // Verify reopening Offers does not create duplicates
    const reopenOffers = await SpecialOfferModel.awardMilestoneLoyaltyOffers(customerId, testCustomer, { sendEmail: false });
    assert.equal(reopenOffers.length, 2, 'Reopening offers must not create duplicate vouchers');

    // Verify notifications created (1 per newly awarded offer)
    const notifs = await NotificationModel.getForAccount(customerId);
    const promoNotifs = notifs.filter(n => n.type === 'PROMO_AWARDED');
    assert.equal(promoNotifs.length, 2, 'Should have exactly 2 PROMO_AWARDED notifications');

    // Mark the older voucher as used, then verify adding 3 more completed trips (total 9) grants 3rd voucher
    await SpecialOfferModel.markUsed(offers[1].code);
    for (let i = 7; i <= 9; i++) {
      await BookingModel.create({
        bookingCode: `BK-TEST-MLS-${i}-${Math.floor(1000 + Math.random() * 9000)}`,
        accountId: customerId,
        pickupAddress: 'London Heathrow Airport Terminal 5',
        dropoffAddress: 'Mayfair, London',
        pickupTime: new Date(),
        passengerName: testCustomer.name,
        passengerPhone: testCustomer.telephone,
        status: 'COMPLETED',
        paymentStatus: 'PAID',
        finalFare: 45.00,
      });
    }
    const offersAt9 = await SpecialOfferModel.awardMilestoneLoyaltyOffers(customerId, testCustomer, { sendEmail: false });
    assert.equal(offersAt9.length, 3, 'Should receive 3 loyalty vouchers for 9 completed journeys');

    // Verify reduction reconciliation: delete 4 completed bookings -> 5 remaining -> floor(5/3) = 1 offer
    await db.query(
      "DELETE FROM bookings WHERE id IN (SELECT id FROM bookings WHERE account_id = $1 AND status = 'COMPLETED' ORDER BY id DESC LIMIT 4)",
      [customerId]
    );
    const offersAfterDrop = await SpecialOfferModel.awardMilestoneLoyaltyOffers(customerId, testCustomer, { sendEmail: false });
    assert.equal(offersAfterDrop.length, 1, 'Should remove excess offers when completed bookings drop to 5 (floor(5/3) = 1)');
    assert.equal(offersAfterDrop[0].is_used, true, 'Should prefer removing unused offers before already-redeemed offers');

    // Restore to 6 completed bookings & sync all accounts
    await BookingModel.create({
      bookingCode: `BK-TEST-MLS-6R-${Math.floor(1000 + Math.random() * 9000)}`,
      accountId: customerId,
      pickupAddress: 'London Heathrow Airport Terminal 5',
      dropoffAddress: 'Mayfair, London',
      pickupTime: new Date(),
      passengerName: testCustomer.name,
      passengerPhone: testCustomer.telephone,
      status: 'COMPLETED',
      paymentStatus: 'PAID',
      finalFare: 45.00,
    });
    await SpecialOfferModel.syncAllAccountsLoyaltyOffers({ sendEmail: false, notify: true });
    const finalOffers = await SpecialOfferModel.getOffersForAccount(customerId);
    assert.equal(finalOffers.length, 2, 'syncAllAccountsLoyaltyOffers must ensure 6 completed bookings have 2 loyalty offers');
  });

  test('2. Booking creation records in-account notification with link to booking', async () => {
    const customerId = testCustomer.id;
    const bookingCode = `BK-NOTIF-${Math.floor(100000 + Math.random() * 900000)}`;

    const booking = await BookingModel.create({
      bookingCode,
      accountId: customerId,
      pickupAddress: 'King\'s Cross Station',
      dropoffAddress: 'Canary Wharf',
      pickupTime: new Date(),
      passengerName: testCustomer.name,
      passengerPhone: testCustomer.telephone,
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      finalFare: 38.25,
    });

    const notif = await NotificationModel.create({
      accountId: customerId,
      bookingId: booking.id,
      title: 'Booking Confirmed — #' + booking.booking_code,
      message: `Your minicab booking #${booking.booking_code} from ${booking.pickup_address} to ${booking.dropoff_address} has been confirmed. Click to view details of your journey.`,
      type: 'BOOKING_CONFIRMED',
    });

    assert.ok(notif, 'Notification should be created');
    assert.equal(notif.account_id, customerId);
    assert.equal(notif.booking_id, booking.id);
    assert.equal(notif.type, 'BOOKING_CONFIRMED');

    const customerNotifs = await NotificationModel.getForAccount(customerId);
    const found = customerNotifs.find(n => n.id === notif.id);
    assert.ok(found, 'Should retrieve created notification from getForAccount');
    assert.equal(found.booking_code, bookingCode, 'Should include joined booking_code');
  });
});
