const db = require('../config/db');

// Per-account mutex to prevent duplicate voucher generation on concurrent requests
const accountSyncLocks = new Map();

class SpecialOfferModel {
  static async findByCode(code) {
    if (!code) return null;
    const res = await db.query(
      'SELECT * FROM special_offers WHERE UPPER(code) = UPPER($1) LIMIT 1',
      [code.trim()]
    );
    return res.rows[0] || null;
  }

  static async findActiveByCode(code) {
    if (!code) return null;
    const res = await db.query(
      'SELECT * FROM special_offers WHERE UPPER(code) = UPPER($1) AND is_used = FALSE LIMIT 1',
      [code.trim()]
    );
    return res.rows[0] || null;
  }

  static async getOffersForAccount(accountId) {
    const res = await db.query(
      'SELECT * FROM special_offers WHERE account_id = $1 ORDER BY created_at DESC, id DESC',
      [accountId]
    );
    return res.rows;
  }

  static async createOffer({ code, accountId, discountAmount = 10.00 }) {
    const sql = `
      INSERT INTO special_offers (code, account_id, discount_amount, is_used)
      VALUES ($1, $2, $3, FALSE)
      ON CONFLICT (code) DO NOTHING
      RETURNING *
    `;
    const res = await db.query(sql, [code.trim().toUpperCase(), accountId, discountAmount]);
    return res.rows[0] || null;
  }

  static async markUsed(code) {
    const res = await db.query(
      'UPDATE special_offers SET is_used = TRUE, used_at = CURRENT_TIMESTAMP WHERE UPPER(code) = UPPER($1) RETURNING *',
      [code.trim()]
    );
    return res.rows[0] || null;
  }

  static async generateUniqueLoyaltyCode() {
    let promoCode = '';
    let attempts = 0;
    while (attempts < 20) {
      promoCode = 'LOYALTY10-' + Math.floor(1000 + Math.random() * 9000);
      const existing = await this.findByCode(promoCode);
      if (!existing) return promoCode;
      attempts++;
    }
    return 'LOYALTY10-' + Date.now().toString().slice(-6);
  }

  /**
   * Loyalty Offer Milestone Reconciliation:
   * Awards 1 loyalty voucher (£10 GBP) for every 3 completed bookings:
   *   expectedOffers = Math.floor(completedCount / 3)
   * If existing loyalty offers < expectedOffers: generates the missing vouchers.
   * If existing loyalty offers > expectedOffers: removes excess offers (unused newest first).
   */
  static async awardMilestoneLoyaltyOffers(accountId, customerInfo = null, options = {}) {
    if (!accountId) return [];

    const lockKey = String(accountId);
    const previous = accountSyncLocks.get(lockKey) || Promise.resolve();
    let releaseLock;
    const currentLock = new Promise(resolve => { releaseLock = resolve; });
    const chained = previous.then(() => currentLock);
    accountSyncLocks.set(lockKey, chained);

    await previous.catch(() => {});

    try {
      const { sendEmail = true, notify = true } = options;
      const BookingModel = require('./bookingModel');
      const NotificationModel = require('./notificationModel');
      const { sendSpecialOfferEmail } = require('../services/emailService');

      const completedCount = await BookingModel.countCompletedByCustomer(accountId);
      const expectedCount = Math.floor(completedCount / 3);
      const currentOffers = await this.getOffersForAccount(accountId);
      const existingLoyalty = currentOffers.filter(
        o => o.code && o.code.toUpperCase().startsWith('LOYALTY10-')
      );

      if (existingLoyalty.length < expectedCount) {
        const missingCount = expectedCount - existingLoyalty.length;
        let customer = customerInfo;
        if (!customer && (notify || sendEmail)) {
          const AccountModel = require('./accountModel');
          customer = await AccountModel.findById(accountId);
        }

        for (let i = 0; i < missingCount; i++) {
          const promoCode = await this.generateUniqueLoyaltyCode();
          const created = await this.createOffer({
            code: promoCode,
            accountId,
            discountAmount: 10.00,
          });

          if (created) {
            if (notify) {
              await NotificationModel.create({
                accountId,
                bookingId: null,
                title: 'Special Loyalty Reward Awarded!',
                message: `Congratulations on completing ${completedCount} journeys! Use promo code ${promoCode} for £10 off your next ride.`,
                type: 'PROMO_AWARDED',
              }).catch(() => {});
            }

            if (sendEmail && customer && customer.email) {
              sendSpecialOfferEmail({
                toEmail: customer.email,
                name: customer.name || 'Valued Customer',
                promoCode,
                discountAmount: 10.00,
              }).catch(() => {});
            }
          }
        }
      } else if (existingLoyalty.length > expectedCount) {
        const excessCount = existingLoyalty.length - expectedCount;
        // Prefer removing unused offers first, newest first
        const sortedForRemoval = [...existingLoyalty].sort((a, b) => {
          const aUsed = a.is_used ? 1 : 0;
          const bUsed = b.is_used ? 1 : 0;
          if (aUsed !== bUsed) return aUsed - bUsed;
          const timeDiff = new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
          if (timeDiff !== 0) return timeDiff;
          return (b.id || 0) - (a.id || 0);
        });

        const toRemove = sortedForRemoval.slice(0, excessCount);
        for (const offer of toRemove) {
          await db.query('UPDATE bookings SET voucher_id = NULL WHERE voucher_id = $1', [offer.id]).catch(() => {});
          await db.query('DELETE FROM special_offers WHERE id = $1', [offer.id]);
        }
      }

      return await this.getOffersForAccount(accountId);
    } finally {
      releaseLock();
      if (accountSyncLocks.get(lockKey) === chained) {
        accountSyncLocks.delete(lockKey);
      }
    }
  }

  /**
   * Reconciles milestone loyalty offers across ALL accounts in the database
   * so every account matches Math.floor(completedBookings / 3).
   */
  static async syncAllAccountsLoyaltyOffers({ sendEmail = false, notify = true } = {}) {
    const [accountsRes, completedRes, offersRes] = await Promise.all([
      db.query('SELECT id, name, email FROM accounts ORDER BY id ASC'),
      db.query("SELECT account_id FROM bookings WHERE status = 'COMPLETED'"),
      db.query('SELECT id, account_id, code FROM special_offers'),
    ]);

    const completedMap = new Map();
    for (const row of completedRes.rows) {
      const accId = row.account_id;
      completedMap.set(accId, (completedMap.get(accId) || 0) + 1);
    }

    const loyaltyMap = new Map();
    for (const row of offersRes.rows) {
      if (row.code && row.code.toUpperCase().startsWith('LOYALTY10-')) {
        const accId = row.account_id;
        loyaltyMap.set(accId, (loyaltyMap.get(accId) || 0) + 1);
      }
    }

    const adjusted = [];
    for (const acc of accountsRes.rows) {
      const completedCount = completedMap.get(acc.id) || 0;
      const expectedCount = Math.floor(completedCount / 3);
      const currentLoyaltyCount = loyaltyMap.get(acc.id) || 0;

      if (currentLoyaltyCount !== expectedCount) {
        await this.awardMilestoneLoyaltyOffers(acc.id, acc, { sendEmail, notify });
        adjusted.push({
          accountId: acc.id,
          email: acc.email,
          completedCount,
          previousLoyaltyCount: currentLoyaltyCount,
          expectedCount,
        });
      }
    }

    return {
      totalAccounts: accountsRes.rows.length,
      adjustedCount: adjusted.length,
      adjusted,
    };
  }
}

module.exports = SpecialOfferModel;

