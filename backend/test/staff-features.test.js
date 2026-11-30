const test = require('node:test');
const assert = require('node:assert/strict');
const StaffController = require('../src/controllers/staffController');
const AccountModel = require('../src/models/accountModel');
const SpecialOfferModel = require('../src/models/specialOfferModel');
const RefundModel = require('../src/models/refundModel');
const BookingModel = require('../src/models/bookingModel');
const NotificationModel = require('../src/models/notificationModel');
const BookingController = require('../src/controllers/bookingController');

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
  };
}

test('Sprint Feature: Phone Booking Desk Step 2 & Staff Account/Role Management', async (t) => {
  let testCustomer = null;

  await t.test('Setup: ensure test customer account exists', async () => {
    testCustomer = await AccountModel.findByEmail('david.test.staff@example.com');
    if (!testCustomer) {
      const code = 'CUST-TST-' + Math.floor(1000 + Math.random() * 9000);
      testCustomer = await AccountModel.create({
        accountCode: code,
        name: 'David Test',
        email: 'david.test.staff@example.com',
        address: '123 Test St, London',
        telephone: '+447000000001',
        passwordHash: 'dummyhash',
        mockCardRef: 'MOCK-CARD-1234',
      });
    }
    assert.ok(testCustomer);
  });

  await t.test('1. Staff Phone Booking with 7-Seat MPV, passenger count, and payment method', async () => {
    const req = {
      user: {
        id: 99,
        name: 'Agent Sarah Connor',
        role: 'STAFF',
      },
      body: {
        customerId: testCustomer.id,
        pickupAddress: 'Paddington Station, London',
        dropoffAddress: 'Gatwick Airport',
        service: 'Airport transfer',
        vehicleCapacity: 7,
        passengerCount: 6,
        paymentMethod: 'INVOICE',
        notes: 'VIP Delegation',
      },
    };
    const res = createMockRes();

    await StaffController.createStaffBooking(req, res);
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.booking.vehicle_capacity, 7);
    assert.equal(parseFloat(res.body.booking.base_fare), 65.00); // 7-passenger Airport transfer is £65.00
    assert.equal(parseFloat(res.body.booking.discount_amount), 0.00); // No 15% online discount
    assert.equal(res.body.booking.payment_method, 'INVOICE');
    assert.equal(res.body.booking.card_ref_used, 'Corporate Invoice Net-30');
    assert.equal(parseFloat(res.body.booking.final_fare), 65.00);
    assert.equal(res.body.booking.staff_name, 'Agent Sarah Connor');

    const customerBookings = await BookingModel.findByAccountId(testCustomer.id);
    const saved = customerBookings.find(b => b.booking_code === res.body.booking.booking_code);
    assert.ok(saved);
    assert.equal(saved.staff_name, 'Agent Sarah Connor');
  });

  await t.test('2. Staff Phone Booking with Voucher Code applies discount to Table 8 fare', async () => {
    const voucherCode = 'TST-STAFF-VOUCHER-' + Math.floor(1000 + Math.random() * 9000);
    await SpecialOfferModel.createOffer({
      code: voucherCode,
      accountId: testCustomer.id,
      discountAmount: 15.00,
    });

    const req = {
      body: {
        customerId: testCustomer.id,
        pickupAddress: 'Vauxhall, London',
        dropoffAddress: 'Heathrow Airport Terminal 5',
        service: 'Airport transfer',
        vehicleCapacity: 4,
        passengerCount: 2,
        paymentMethod: 'MOCK_CARD',
        promoCode: voucherCode,
      },
    };
    const res = createMockRes();

    await StaffController.createStaffBooking(req, res);
    assert.equal(res.statusCode, 201);
    assert.equal(parseFloat(res.body.booking.base_fare), 45.00);
    assert.equal(parseFloat(res.body.booking.promo_discount), 15.00);
    assert.equal(parseFloat(res.body.booking.final_fare), 30.00); // £45 - £15 = £30
    assert.equal(res.body.booking.payment_method, 'MOCK_CARD');
    assert.equal(res.body.booking.payment_status, 'PAID');
  });

  await t.test('3. Verify Promo Code endpoint validates active voucher', async () => {
    await SpecialOfferModel.createOffer({
      code: 'SAVE10',
      accountId: testCustomer.id,
      discountAmount: 10.00,
    });

    const validReq = {
      body: { code: 'SAVE10', customerId: testCustomer.id },
    };
    const validRes = createMockRes();
    await StaffController.verifyPromoCode(validReq, validRes);
    assert.equal(validRes.statusCode, 200);
    assert.equal(validRes.body.valid, true);
    assert.equal(validRes.body.discountAmount, 10.00);

    const invalidReq = {
      body: { code: 'NONEXISTENT_CODE_XYZ', customerId: testCustomer.id },
    };
    const invalidRes = createMockRes();
    await StaffController.verifyPromoCode(invalidReq, invalidRes);
    assert.equal(invalidRes.statusCode, 400);
    assert.equal(invalidRes.body.valid, false);
  });

  await t.test('3b. Staff getCustomerVouchers returns active vouchers belonging to customer', async () => {
    const custVoucherCode = 'PHC-CUST-ACTIVE-' + Math.floor(1000 + Math.random() * 9000);
    await SpecialOfferModel.createOffer({
      code: custVoucherCode,
      accountId: testCustomer.id,
      discountAmount: 12.50,
    });

    const req = {
      params: { id: testCustomer.id },
      user: { role: 'STAFF', email: 'staff@privatehirecars.com' },
    };
    const res = createMockRes();
    await StaffController.getCustomerVouchers(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.ok(Array.isArray(res.body.vouchers));
    assert.ok(Array.isArray(res.body.activeVouchers));
    assert.ok(res.body.activeVouchers.some(v => v.code === custVoucherCode));
  });

  await t.test('4. Staff getAllAccounts returns all database fields including role and updated_at', async () => {
    const req = { user: { role: 'STAFF', email: 'staff@privatehirecars.com' } };
    const res = createMockRes();
    await StaffController.getAllAccounts(req, res);
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.body.accounts));
    assert.ok(res.body.accounts.length > 0);

    const sample = res.body.accounts[0];
    assert.ok('id' in sample);
    assert.ok('account_code' in sample);
    assert.ok('name' in sample);
    assert.ok('email' in sample);
    assert.ok('telephone' in sample);
    assert.ok('address' in sample);
    assert.ok('mock_card_ref' in sample);
    assert.ok('status' in sample);
    assert.ok('role' in sample);
    assert.ok('created_at' in sample);
  });

  await t.test('5. updateAccountRole rejects non-admin users with 403', async () => {
    const nonAdminReq = {
      user: { role: 'STAFF', email: 'regularstaff@privatehirecars.com' },
      params: { id: testCustomer.id },
      body: { role: 'ADMIN' },
    };
    const nonAdminRes = createMockRes();
    await StaffController.updateAccountRole(nonAdminReq, nonAdminRes);
    assert.equal(nonAdminRes.statusCode, 403);
    assert.equal(nonAdminRes.body.code, 'FORBIDDEN_ADMIN_ONLY');
  });

  await t.test('6. updateAccountRole allows ADMIN user to modify role', async () => {
    const adminReq = {
      user: { role: 'ADMIN', email: 'longhvn2006@gmail.com' },
      params: { id: testCustomer.id },
      body: { role: 'STAFF' },
    };
    const adminRes = createMockRes();
    await StaffController.updateAccountRole(adminReq, adminRes);
    assert.equal(adminRes.statusCode, 200);
    assert.equal(adminRes.body.account.role, 'STAFF');

    // Restore to CUSTOMER
    const restoreReq = {
      user: { role: 'ADMIN', email: 'nguyennhanduc20345@gmail.com' },
      params: { id: testCustomer.id },
      body: { role: 'CUSTOMER' },
    };
    const restoreRes = createMockRes();
    await StaffController.updateAccountRole(restoreReq, restoreRes);
    assert.equal(restoreRes.statusCode, 200);
    assert.equal(restoreRes.body.account.role, 'CUSTOMER');
  });

  await t.test('7. Special Offer Voucher: Reusing used voucher is blocked (400) and non-existent is rejected (400)', async () => {
    const reuseCode = 'REUSETEST-' + Math.floor(1000 + Math.random() * 9000);
    await SpecialOfferModel.createOffer({
      code: reuseCode,
      accountId: testCustomer.id,
      discountAmount: 15.00,
    });
    // Mark as used
    await SpecialOfferModel.markUsed(reuseCode);

    // Verify reusing fails
    const usedReq = {
      body: { code: reuseCode, customerId: testCustomer.id },
    };
    const usedRes = createMockRes();
    await StaffController.verifyPromoCode(usedReq, usedRes);
    assert.equal(usedRes.statusCode, 400);
    assert.equal(usedRes.body.valid, false);
    assert.equal(usedRes.body.code, 'VOUCHER_ALREADY_USED');
    assert.equal(usedRes.body.message, 'You have already used this voucher code.');

    // Verify non-existent fails
    const missingReq = {
      body: { code: 'TOTALLY_FAKE_CODE_999', customerId: testCustomer.id },
    };
    const missingRes = createMockRes();
    await StaffController.verifyPromoCode(missingReq, missingRes);
    assert.equal(missingRes.statusCode, 400);
    assert.equal(missingRes.body.valid, false);
    assert.equal(missingRes.body.code, 'VOUCHER_NOT_FOUND');
    assert.equal(missingRes.body.message, 'Voucher code does not exist.');
  });

  await t.test('8. Refund Processing sends notification to customer and getPending includes journey details', async () => {
    // Create a confirmed booking with mock card
    const booking = await BookingModel.create({
      bookingCode: 'BK-RF-TST-' + Math.floor(100000 + Math.random() * 900000),
      accountId: testCustomer.id,
      pickupAddress: 'Mayfair, London W1',
      dropoffAddress: 'Heathrow Airport Terminal 5, TW6 2GA',
      pickupTime: new Date(Date.now() + 48 * 3600 * 1000),
      fareAmount: 85.00,
      paymentMethod: 'CARD',
      cardRefUsed: 'MOCK-VISA-4242',
      status: 'CONFIRMED',
      paymentStatus: 'PAID',
      notes: 'Test journey for refund verification',
    });

    // Create a refund request
    const refund = await RefundModel.create({
      bookingId: booking.id,
      accountId: testCustomer.id,
      amount: 85.00,
      reason: 'Cancellation refund: Journey cancelled >= 24h prior to pickup',
    });
    assert.ok(refund.id);

    // Test getPending includes journey fields
    const pendingList = await RefundModel.getPending();
    const found = pendingList.find(r => r.id === refund.id);
    assert.ok(found);
    assert.equal(found.booking_code, booking.booking_code);
    assert.equal(found.pickup_address, 'Mayfair, London W1');
    assert.equal(found.customer_email, testCustomer.email);

    // Process the refund with staff reasoning notes
    const dbStaff = await AccountModel.findById(1);
    const staffUser = dbStaff || { id: 1, name: 'Staff Dispatcher', role: 'STAFF' };
    const procReq = {
      params: { id: refund.id },
      user: staffUser,
      body: { staffNotes: 'Approved cancellation refund >=24h policy' },
    };
    const procRes = createMockRes();
    await StaffController.processRefund(procReq, procRes);
    assert.equal(procRes.statusCode, 200);
    assert.equal(procRes.body.success, true);
    assert.equal(procRes.body.refund.staff_notes, 'Approved cancellation refund >=24h policy');

    // Verify refund list includes staff link and notes
    const updatedList = await RefundModel.getPending();
    const processedRecord = updatedList.find(r => r.id === refund.id);
    assert.ok(processedRecord);
    assert.equal(processedRecord.status, 'PROCESSED');
    assert.equal(processedRecord.staff_notes, 'Approved cancellation refund >=24h policy');
    assert.ok(processedRecord.processed_by_staff_id);

    // Verify customer received REFUND_PROCESSED notification with staff name and reason
    const notifications = await NotificationModel.getByAccountId(testCustomer.id);
    const refundNotif = notifications.find(n => n.type === 'REFUND_PROCESSED' && n.booking_id === booking.id);
    assert.ok(refundNotif);
    assert.equal(refundNotif.title, 'Refund Processed Successfully');
    assert.ok(refundNotif.message.includes('85.00'));
    assert.ok(refundNotif.message.includes('Approved cancellation refund >=24h policy'));
    assert.ok(refundNotif.message.includes(staffUser.name));
    assert.equal(refundNotif.processed_by_staff_name, staffUser.name);
    assert.equal(refundNotif.staff_notes, 'Approved cancellation refund >=24h policy');

    // Requirement 2: Attempting to re-process an already PROCESSED refund is blocked without modifying data
    const duplicateProcReq = {
      params: { id: refund.id },
      user: staffUser,
      body: { staffNotes: 'Malicious overwrite attempt' },
    };
    const duplicateProcRes = createMockRes();
    await StaffController.processRefund(duplicateProcReq, duplicateProcRes);
    assert.equal(duplicateProcRes.statusCode, 400);
    assert.equal(duplicateProcRes.body.success, false);
    assert.equal(duplicateProcRes.body.code, 'REFUND_ALREADY_PROCESSED');

    // Ensure staff notes and processed record were NOT modified
    const verifiedRecord = await RefundModel.findById(refund.id);
    assert.equal(verifiedRecord.staff_notes, 'Approved cancellation refund >=24h policy');

    // Ensure no duplicate notification was created
    const notifsAfter = await NotificationModel.getByAccountId(testCustomer.id);
    const refundNotifsCount = notifsAfter.filter(n => n.type === 'REFUND_PROCESSED' && n.booking_id === booking.id).length;
    assert.equal(refundNotifsCount, 1, 'Should have exactly 1 notification, duplicate prevented');
  });

  await t.test('9. Voucher strict account ownership: Cross-account voucher use is rejected (403) and random code is rejected (400)', async () => {
    // 1. Create a voucher linked exclusively to Customer A (testCustomer.id)
    const privateVoucher = 'PRIVATE-VOUCHER-' + Math.floor(1000 + Math.random() * 9000);
    await SpecialOfferModel.createOffer({
      code: privateVoucher,
      accountId: testCustomer.id,
      discountAmount: 20.00,
    });

    // 2. Customer B attempts to verify Customer A's voucher via Staff phone booking
    const crossAccountReq = {
      body: { code: privateVoucher, customerId: 999999 },
    };
    const crossAccountRes = createMockRes();
    await StaffController.verifyPromoCode(crossAccountReq, crossAccountRes);
    assert.equal(crossAccountRes.statusCode, 403);
    assert.equal(crossAccountRes.body.valid, false);
    assert.equal(crossAccountRes.body.code, 'OFFER_DIFFERENT_CUSTOMER');
    assert.equal(crossAccountRes.body.message, 'You are not eligible to use this voucher code. This code belongs to another account.');

    // 3. Online customer validatePromoCode with mismatched customerId
    const onlineCrossReq = {
      body: { code: privateVoucher, customerId: 999999 },
    };
    const onlineCrossRes = createMockRes();
    await BookingController.validatePromoCode(onlineCrossReq, onlineCrossRes);
    assert.equal(onlineCrossRes.statusCode, 403);
    assert.equal(onlineCrossRes.body.valid, false);
    assert.equal(onlineCrossRes.body.code, 'OFFER_DIFFERENT_CUSTOMER');

    // 4. Online customer validatePromoCode with random non-existent code
    const randomReq = {
      body: { code: 'RANDOM_INVENTED_CODE_888', customerId: testCustomer.id },
    };
    const randomRes = createMockRes();
    await BookingController.validatePromoCode(randomReq, randomRes);
    assert.equal(randomRes.statusCode, 400);
    assert.equal(randomRes.body.valid, false);
    assert.equal(randomRes.body.code, 'VOUCHER_NOT_FOUND');
    assert.equal(randomRes.body.message, 'Voucher code does not exist.');

    // 5. Valid owner verifies their own voucher successfully
    const ownerReq = {
      body: { code: privateVoucher, customerId: testCustomer.id },
    };
    const ownerRes = createMockRes();
    await StaffController.verifyPromoCode(ownerReq, ownerRes);
    assert.equal(ownerRes.statusCode, 200);
    assert.equal(ownerRes.body.valid, true);
    assert.equal(ownerRes.body.discountAmount, 20.00);
  });

  await t.test('10. Staff replies to customer enquiry: sends email, returns staff_name, and records response', async () => {
    const EnquiryModel = require('../src/models/enquiryModel');
    const createdEnq = await EnquiryModel.create({
      name: 'Enquiry Test Customer',
      email: 'enquiry.test@example.com',
      subject: 'Vehicle child seat request',
      message: 'Can I request a baby seat for my upcoming airport transfer?',
    });
    assert.ok(createdEnq.id);

    const replyReq = {
      params: { id: createdEnq.id },
      body: {
        replyText: 'Yes, child seats are available on request at no extra charge.',
      },
      user: {
        id: testCustomer.id,
        name: 'Agent David Smith',
        role: 'STAFF',
      },
    };
    const replyRes = createMockRes();
    await StaffController.replyEnquiry(replyReq, replyRes);

    assert.equal(replyRes.statusCode, 200);
    assert.equal(replyRes.body.success, true);
    assert.equal(replyRes.body.enquiry.status, 'RESOLVED');
    assert.equal(replyRes.body.enquiry.staff_name, testCustomer.name);
    assert.equal(replyRes.body.enquiry.staff_reply, 'Yes, child seats are available on request at no extra charge.');
    assert.ok(replyRes.body.enquiry.reference_code.startsWith('ENQ-'));
  });
});
