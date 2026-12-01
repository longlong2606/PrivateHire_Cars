const BookingModel = require('../models/bookingModel');
const AccountModel = require('../models/accountModel');
const VehicleModel = require('../models/vehicleModel');
const DriverModel = require('../models/driverModel');
const RefundModel = require('../models/refundModel');
const EnquiryModel = require('../models/enquiryModel');
const NotificationModel = require('../models/notificationModel');
const SpecialOfferModel = require('../models/specialOfferModel');
const ServiceModel = require('../models/serviceModel');
const db = require('../config/db');
const { sendSpecialOfferEmail, sendBookingConfirmationEmail, sendEnquiryReplyEmail, sendEmail, formatEmailDateTime } = require('../services/emailService');

class StaffController {
  /**
   * [P06]: Lấy toàn bộ danh sách đặt xe của hệ thống
   */
  static async getAllBookings(req, res) {
    try {
      const bookings = await BookingModel.getAllForStaff();
      res.json({ success: true, count: bookings.length, bookings });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [P06]: Tìm kiếm khách hàng theo Email hoặc Số điện thoại (Caller verification)
   */
  static async searchCustomer(req, res) {
    try {
      const { query } = req.query;
      if (!query || !query.trim()) {
        return res.status(400).json({ success: false, message: 'Search query is required' });
      }

      const q = query.trim().toLowerCase();
      const db = require('../config/db');
      const sql = `
        SELECT id, account_code, name, email, telephone, address, mock_card_ref, status, created_at
        FROM accounts
        WHERE LOWER(email) LIKE $1 OR LOWER(telephone) LIKE $1 OR LOWER(name) LIKE $1
        ORDER BY id ASC
        LIMIT 10
      `;
      const result = await db.query(sql, [`%${q}%`]);
      res.json({ success: true, count: result.rows.length, customers: result.rows, customer: result.rows[0] });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [Epic 2]: Đặt xe qua nhân viên tổng đài (Staff Assisted Booking)
   * QUY TẮC P02: Không áp dụng giảm giá 15% trực tuyến!
   * Hỗ trợ chọn loại xe (4/7 chỗ), số lượng khách (1-7), phương thức thanh toán và áp mã voucher giảm giá.
   */
  static async createStaffBooking(req, res) {
    try {
      const {
        customerId,
        accountId,
        pickupAddress,
        dropoffAddress,
        pickupTime,
        service,
        serviceName,
        vehicleCapacity,
        passengerCount,
        paymentMethod = 'CASH',
        promoCode,
        voucherCode,
        offerCode,
        notes,
      } = req.body;

      const targetCustomerId = customerId || accountId;
      if (!targetCustomerId) {
        return res.status(400).json({ success: false, message: 'Customer ID or Account ID is required.' });
      }

      const customer = await AccountModel.findById(targetCustomerId);
      if (!customer) {
        return res.status(404).json({ success: false, message: 'Customer account not found' });
      }

      let numPax = 1;
      if (passengerCount !== undefined && passengerCount !== null && passengerCount !== '') {
        numPax = Number(passengerCount);
        if (isNaN(numPax) || !Number.isInteger(numPax) || numPax < 1) {
          return res.status(400).json({
            success: false,
            code: 'INVALID_PASSENGER_COUNT',
            message: 'Passenger count must be a positive whole integer (at least 1). Decimals, zero, and negative numbers are not permitted.',
          });
        }
        if (numPax > 7) {
          return res.status(400).json({
            success: false,
            code: 'EXCEEDS_MAX_PASSENGERS',
            message: 'Maximum passenger capacity across our entire fleet is 7 passengers.',
          });
        }
      }
      const pCount = numPax;

      let capacity = vehicleCapacity ? parseInt(vehicleCapacity, 10) : (pCount > 4 ? 7 : 4);
      if (pCount > 4 && capacity < 7) {
        capacity = 7;
      }
      if (pCount > capacity) {
        return res.status(400).json({
          success: false,
          code: 'PASSENGERS_EXCEED_CAPACITY',
          message: `Passenger count (${pCount}) exceeds selected vehicle capacity (${capacity} seats). Please select 7-Seat MPV.`,
        });
      }

      const requestedService = service || serviceName || 'Airport transfer';
      const quote = await ServiceModel.calculateFareAndDuration(requestedService, capacity);

      const baseFare = quote ? quote.fixedFare : (capacity === 7 ? 65.00 : 45.00);
      const duration = quote ? quote.occupiedDurationMinutes : 60;
      const serviceId = quote ? quote.serviceId : null;
      const resolvedServiceName = quote ? quote.serviceName : requestedService;

      // Staff assisted has NO 15% online discount (P02), but vouchers can be applied!
      let promoDiscount = 0.00;
      let validPromoCode = null;
      let validVoucherId = null;
      const incomingCode = (promoCode || voucherCode || offerCode || '').trim();

      if (incomingCode) {
        const offer = await SpecialOfferModel.findByCode(incomingCode.toUpperCase());
        if (!offer) {
          return res.status(400).json({ success: false, code: 'VOUCHER_NOT_FOUND', message: 'Voucher code does not exist.' });
        }
        if (offer.is_used) {
          return res.status(400).json({ success: false, code: 'VOUCHER_ALREADY_USED', message: 'You have already used this voucher code.' });
        }
        if (offer.account_id && parseInt(offer.account_id, 10) !== parseInt(customer.id, 10)) {
          return res.status(403).json({ success: false, code: 'OFFER_DIFFERENT_CUSTOMER', message: 'You are not eligible to use this voucher code. This code belongs to another account.' });
        }
        promoDiscount = parseFloat(offer.discount_amount);
        validPromoCode = offer.code;
        validVoucherId = offer.id;
      }

      const finalFare = Math.max(0, Math.round((baseFare - promoDiscount) * 100) / 100);
      const bookingCode = 'BK-STF-' + Math.floor(100000 + Math.random() * 900000);

      const bookingNotes = notes 
        ? `${notes} | Passengers: ${pCount}` 
        : `Assisted Phone Booking | Passengers: ${pCount}`;

      const codeSuffix = bookingCode.replace(/^BK-/, '');
      let paymentReference = null;
      let cardRef = null;

      const normMethod = (paymentMethod || 'CASH').toUpperCase();
      if (normMethod === 'CASH') {
        paymentReference = `TXN-CSH-${codeSuffix}`;
        cardRef = null; // Cash must NEVER show Visa Card strings
      } else if (normMethod === 'PAYPAL') {
        paymentReference = `TXN-PP-${codeSuffix}-${Math.floor(1000 + Math.random() * 9000)}`;
        cardRef = null;
      } else if (normMethod === 'MOCK_CARD' || normMethod === 'CARD') {
        paymentReference = `TXN-CARD-${codeSuffix}-${Math.floor(1000 + Math.random() * 9000)}`;
        cardRef = customer.mock_card_ref || customer.mockCardRef || '•••• •••• •••• 4242';
      } else {
        paymentReference = `TXN-${normMethod}-${codeSuffix}`;
        cardRef = paymentMethod === 'INVOICE' ? 'Corporate Invoice Net-30' : null;
      }

      const resolvedStaffName = (req.user && req.user.name) || req.body.staffName || req.body.staff_name || 'Call Centre Operations';
      const resolvedStaffId = (req.user && req.user.id) || req.body.staffId || req.body.staff_id || null;

      let assignedVehicleId = null;
      let requestedDriverId = null;
      if (req.body.vehicleId) {
        const db = require('../config/db');
        const vRes = await db.query('SELECT v.*, d.id as chauffeur_id FROM vehicles v LEFT JOIN drivers d ON v.driver_id = d.id WHERE v.id = $1', [req.body.vehicleId]);
        if (vRes.rows.length > 0) {
          const vCap = parseInt(vRes.rows[0].capacity, 10) || 4;
          if (vCap < pCount || vCap < capacity) {
            return res.status(400).json({
              success: false,
              code: 'PASSENGERS_EXCEED_CAPACITY',
              message: `Selected vehicle capacity (${vCap} seats) cannot accommodate ${pCount} passengers.`,
            });
          }
          assignedVehicleId = vRes.rows[0].id;
          requestedDriverId = vRes.rows[0].chauffeur_id;
        }
      }

      const channel = (req.body.channel || 'TELEPHONE').toUpperCase();
      const requestedStatus = (req.body.status || '').toUpperCase();
      const isDirectConfirmed = requestedStatus === 'CONFIRMED' || (req.body.isDirectConfirmed === true) || (!req.body.channel && paymentMethod === 'MOCK_CARD' && requestedStatus !== 'PENDING');

      const bookingStatus = isDirectConfirmed ? 'CONFIRMED' : 'PENDING';
      const paymentStatus = isDirectConfirmed ? (paymentMethod === 'MOCK_CARD' ? 'PAID' : 'UNPAID') : 'UNPAID';
      const paidAmount = paymentStatus === 'PAID' ? finalFare : 0.00;
      const assignedDriverId = isDirectConfirmed ? requestedDriverId : null;

      if (isDirectConfirmed && validPromoCode) {
        await SpecialOfferModel.markUsed(validPromoCode).catch(() => {});
      }

      const booking = await BookingModel.create({
        bookingCode,
        accountId: customer.id,
        pickupAddress,
        dropoffAddress,
        pickupTime: pickupTime ? new Date(pickupTime) : new Date(Date.now() + 3600000),
        passengerName: customer.name,
        passengerPhone: customer.telephone,
        carType: capacity === 7 ? 'Seven-Passenger Executive MPV' : 'Four-Passenger Executive Saloon',
        fareAmount: baseFare,
        paymentMethod,
        cardRefUsed: cardRef,
        paymentReference,
        status: bookingStatus,
        paymentStatus,
        paidAmount,
        notes: bookingNotes,
        serviceId,
        serviceName: resolvedServiceName,
        vehicleCapacity: capacity,
        fareCurrency: 'GBP',
        occupiedDurationMinutes: duration,
        bookingChannel: channel,
        baseFare: baseFare,
        discountAmount: 0.00, // No 15% online discount for staff/phone bookings
        promoCode: validPromoCode,
        promoDiscount: promoDiscount,
        voucherCode: validPromoCode,
        voucherId: validVoucherId,
        finalFare: finalFare,
        staffId: resolvedStaffId,
        staffName: resolvedStaffName,
        passengerCount: pCount,
        vehicleId: assignedVehicleId,
        driverId: assignedDriverId,
        requestedDriverId: requestedDriverId,
      });

      // Confirmation actions only if directly confirmed
      if (isDirectConfirmed) {
        await NotificationModel.create({
          accountId: customer.id,
          bookingId: booking.id,
          title: 'Assisted Booking Created — #' + booking.booking_code,
          message: `Staff ${resolvedStaffName} has scheduled minicab booking #${booking.booking_code} for you from ${pickupAddress} to ${dropoffAddress}. Click to view details of your journey.`,
          type: 'BOOKING_CONFIRMED',
        }).catch(err => console.error('Error creating assisted booking notification:', err));

        if (customer && customer.email) {
          sendBookingConfirmationEmail({
            toEmail: customer.email,
            name: customer.name,
            bookingCode: booking.booking_code,
            pickupAddress: booking.pickup_address,
            dropoffAddress: booking.dropoff_address,
            pickupTime: booking.pickup_time,
            bookingTime: booking.created_at || new Date(),
            serviceName: booking.service_name || 'Staff Assisted Journey',
            vehicleCapacity: booking.vehicle_capacity || capacity,
            fareAmount: booking.final_fare || booking.fare_amount,
            paymentMethod: booking.payment_method,
            paymentStatus: booking.payment_status,
          }).catch(err => console.warn(`⚠️ [Staff Booking Email Notice]: ${err.message}`));
        }
      }

      res.status(201).json({
        success: true,
        message: isDirectConfirmed
          ? 'Staff assisted booking confirmed successfully (Standard Table 8 Fare, No Online Discount).'
          : 'Staff assisted booking created in PENDING status. Please review and confirm booking with customer.',
        booking,
        fareBreakdown: {
          baseFare,
          onlineDiscount: 0.00,
          promoDiscount,
          finalFare,
          promoCode: validPromoCode,
        },
      });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [Epic 2]: Xác nhận cuốc xe Staff Assisted Booking (Telephone / In-Person)
   * Kiểm tra giờ đón, giá chính thức, sức chứa, availability xe/tài xế, offer và thanh toán mô phỏng
   */
  static async confirmStaffBooking(req, res) {
    const { simulatePayment } = require('./bookingController');
    return simulatePayment(req, res);
  }

  /**
   * [P03]: Cập nhật trạng thái lộ trình (Journey Simulation)
   * Confirmed -> Assigned (Cần tài xế hoạt động) -> EnRoute -> Completed
   */
  static async updateJourneyStatus(req, res) {
    try {
      const bookingId = req.params.id;
      const { status, driverId, vehicleId } = req.body;

      const booking = await BookingModel.findById(bookingId);
      if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

      // Pending bookings cannot be dispatched or assigned
      if (booking.status === 'PENDING') {
        return res.status(400).json({
          success: false,
          code: 'PENDING_NOT_DISPATCHABLE',
          message: 'Pending bookings cannot be dispatched or assigned. Booking must be confirmed first.',
        });
      }

      if (status === 'ASSIGNED') {
        // Idempotency check: if already ASSIGNED to this driver
        if (booking.status === 'ASSIGNED' && driverId && parseInt(booking.driver_id, 10) === parseInt(driverId, 10)) {
          return res.json({ success: true, message: 'Chauffeur already assigned.', booking });
        }

        if (booking.status !== 'CONFIRMED' && booking.status !== 'ASSIGNED') {
          return res.status(400).json({
            success: false,
            message: `Only CONFIRMED bookings can be assigned a chauffeur. Current status: ${booking.status}`,
          });
        }

        if (!driverId) {
          return res.status(400).json({ success: false, message: 'Driver must be selected to move booking to ASSIGNED' });
        }

        const selectedDriverId = parseInt(driverId, 10);

        // Verification: If customer selected a requested driver, assigned driver MUST match
        if (booking.requested_driver_id && parseInt(booking.requested_driver_id, 10) !== selectedDriverId) {
          return res.status(400).json({
            success: false,
            code: 'DRIVER_MISMATCH',
            message: 'The assigned driver must match the driver selected for this booking.',
          });
        }

        // Verify driver is active
        const db = require('../config/db');
        const dRes = await db.query('SELECT * FROM drivers WHERE id = $1', [selectedDriverId]);
        if (!dRes.rows[0] || dRes.rows[0].status !== 'ACTIVE') {
          return res.status(400).json({
            success: false,
            code: 'DRIVER_NOT_ACTIVE',
            message: 'The selected chauffeur is not active or available.',
          });
        }

        // Check for conflicting bookings excluding this booking
        const hasDConflict = await BookingModel.hasDriverConflict({
          driverId: selectedDriverId,
          pickupTime: booking.pickup_time,
          durationMinutes: booking.occupied_duration_minutes || 60,
          excludeBookingId: booking.id,
        });
        if (hasDConflict) {
          return res.status(400).json({
            success: false,
            code: 'DRIVER_CONFLICT',
            message: 'The selected chauffeur has an overlapping journey conflict with another booking.',
          });
        }

        const staffId = req.user ? req.user.id : null;
        await BookingModel.assignDriver({
          id: bookingId,
          driverId: selectedDriverId,
          staffId,
        });

        let resolvedVehicle = vehicleId || booking.vehicle_id;
        if (!resolvedVehicle) {
          const vRes = await db.query('SELECT id FROM vehicles WHERE driver_id = $1 AND status = $2', [selectedDriverId, 'ACTIVE']);
          if (vRes.rows.length > 0) resolvedVehicle = vRes.rows[0].id;
        }
        if (resolvedVehicle) {
          const vehRow = await VehicleModel.findById(resolvedVehicle);
          const pax = parseInt(booking.passengers, 10) || 1;
          const reqCap = parseInt(booking.vehicle_capacity, 10) || pax;
          if (vehRow && (vehRow.capacity < pax || vehRow.capacity < reqCap)) {
            return res.status(400).json({
              success: false,
              code: 'VEHICLE_CAPACITY_INSUFFICIENT',
              message: `Vehicle ${vehRow.reg_number} (${vehRow.capacity} seats) cannot accommodate booking #${booking.booking_code} (${pax} passengers, requires ${reqCap}-seat tier).`,
            });
          }
          if (!booking.vehicle_id || booking.vehicle_id !== resolvedVehicle) {
            await db.query('UPDATE bookings SET vehicle_id = $1 WHERE id = $2', [resolvedVehicle, bookingId]);
          }
        }
      } else {
        await BookingModel.updateStatus(bookingId, status);
      }

      // [P09]: If booking becomes COMPLETED (or was COMPLETED), reconcile loyalty vouchers (Math.floor(completedCount / 3))
      if ((status === 'COMPLETED' || booking.status === 'COMPLETED') && booking.account_id) {
        await SpecialOfferModel.awardMilestoneLoyaltyOffers(booking.account_id).catch(err => {
          console.error('Error syncing milestone loyalty offer on status update:', err);
        });
      }

      const updated = await BookingModel.findById(bookingId);
      res.json({ success: true, message: `Booking status updated to ${status}`, booking: updated });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [P04]: Kích hoạt thông báo xe đang đến (Approaching Vehicle Alert)
   * Chỉ được kích hoạt khi booking ở trạng thái ENROUTE. Không tạo trùng lặp.
   */
  static async sendApproachingAlert(req, res) {
    try {
      const bookingId = req.params.id;
      const booking = await BookingModel.findById(bookingId);
      if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

      if (booking.status !== 'ENROUTE') {
        return res.status(400).json({
          success: false,
          message: 'Approaching vehicle alert can only be triggered when journey is EnRoute.',
        });
      }

      if (booking.approaching_alert) {
        return res.status(400).json({
          success: false,
          message: 'Approaching vehicle alert has already been sent for this booking. Duplicate notifications prevented (P04).',
        });
      }

      await BookingModel.setApproachingAlert(bookingId);

      const ref = booking.booking_code || `BK-${booking.id}`;
      const reg = booking.vehicle_reg || 'N/A';
      const make = booking.vehicle_model || 'Executive Vehicle';
      const colour = booking.vehicle_colour || '';
      const vehicleDesc = colour ? `${colour} ${make} (${reg})` : `${make} (${reg})`;

      // Create persistent web notification in customer account with booking reference, plate, make, colour, and 10-15 min ETA
      const notif = await NotificationModel.create({
        accountId: booking.account_id,
        bookingId: booking.id,
        title: `Vehicle Approaching — Booking ${ref}`,
        message: `Your ${vehicleDesc} is en route to ${booking.pickup_address} and is expected to arrive in approximately 10–15 minutes. Booking Reference: ${ref}. Chauffeur: ${booking.driver_name || 'Assigned Driver'}. Please be ready at the pickup point.`,
        type: 'APPROACHING_VEHICLE',
      });

      res.json({
        success: true,
        message: 'Approaching vehicle alert dispatched successfully to customer dashboard.',
        notification: notif,
      });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [P03]: Nhân viên xác nhận thu tiền mặt (Confirm Cash Received)
   * Dành cho cuốc xe COMPLETED + CASH + UNPAID -> Chuyển thành PAID
   */
  static async collectCash(req, res) {
    try {
      const bookingId = req.params.id;
      const booking = await BookingModel.findById(bookingId);
      if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

      if (booking.status !== 'COMPLETED') {
        return res.status(400).json({ success: false, message: 'Cash can only be recorded for Completed bookings.' });
      }

      const codeSuffix = (booking.booking_code || '').replace(/^BK-/, '');
      const cashTxnRef = `TXN-CSH-${codeSuffix}-COLLECTED`;
      const cashAmount = parseFloat(booking.final_fare || booking.fare_amount || 0);

      await BookingModel.updatePaymentStatus(bookingId, 'PAID', cashTxnRef, null, cashAmount);
      const updated = await BookingModel.findById(bookingId);

      res.json({
        success: true,
        message: 'Cash payment confirmed and recorded by staff. Receipt is now generated.',
        booking: updated,
        receiptNumber: `REC-${codeSuffix}`,
      });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [P05]: Quản lý danh sách hoàn tiền (Refunds Queue)
   */
  static async getRefunds(req, res) {
    try {
      const refunds = await RefundModel.getPending();
      res.json({ success: true, count: refunds.length, refunds });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [P05]: Xử lý hoàn tiền
   */
  static async processRefund(req, res) {
    try {
      const refundId = req.params.id;
      const staff = req.user;
      const staffNotes = (req.body && (req.body.staffNotes || req.body.notes || req.body.staff_notes || req.body.reason)) || '';

      const staffId = staff ? staff.id : (req.body && req.body.staffId ? req.body.staffId : 1);
      let staffName = (staff && staff.name) || '';
      if (!staffName && staffId) {
        try {
          const staffAcc = await AccountModel.findById(staffId);
          if (staffAcc && staffAcc.name) staffName = staffAcc.name;
        } catch (_) {}
      }
      if (!staffName) staffName = 'Operations Staff';

      // 1. Kiểm tra trạng thái refund ở backend
      const existingRefund = await RefundModel.findById(refundId);
      if (!existingRefund) {
        return res.status(404).json({ success: false, message: 'Refund request not found' });
      }

      // 2. Chặn xử lý lại nếu đã Processed: không tạo thêm giao dịch, không ghi đè staff, thời gian, ghi chú lần đầu
      if (existingRefund.status === 'PROCESSED') {
        return res.status(400).json({
          success: false,
          code: 'REFUND_ALREADY_PROCESSED',
          message: `Refund request #${refundId} has already been processed and cannot be reprocessed. Original record preserved.`,
          refund: existingRefund,
        });
      }

      // 3. Xử lý nguyên tử chặn double-click và request đồng thời
      const processed = await RefundModel.processRefund(refundId, staffId, staffNotes);
      if (!processed) {
        const currentRecord = await RefundModel.findById(refundId);
        return res.status(400).json({
          success: false,
          code: 'REFUND_ALREADY_PROCESSED',
          message: `Refund request #${refundId} has already been processed by a concurrent transaction. Original record preserved.`,
          refund: currentRecord,
        });
      }

      // Update booking payment status: if cancelled -> REFUNDED; if active amendment -> remain PAID with adjusted paid_amount
      const currentBooking = await BookingModel.findById(processed.booking_id);
      if (currentBooking) {
        if (currentBooking.status === 'CANCELLED') {
          await BookingModel.updatePaymentStatus(processed.booking_id, 'REFUNDED');
        } else {
          await db.query(
            'UPDATE bookings SET paid_amount = GREATEST(0, COALESCE(paid_amount, final_fare, fare_amount) - $1) WHERE id = $2',
            [parseFloat(processed.amount), currentBooking.id]
          );
        }
      }

      // [Request 16 & Prompt 9]: Notify customer that refund was processed with staff name and reason
      try {
        const booking = await BookingModel.findById(processed.booking_id);
        const bookingCode = booking ? booking.booking_code : `#${processed.booking_id}`;
        const refundAmount = parseFloat(processed.amount).toFixed(2);
        const noteDetail = staffNotes && String(staffNotes).trim() ? String(staffNotes).trim() : 'Authorized per standard refund policy';

        await NotificationModel.create({
          accountId: processed.account_id,
          bookingId: processed.booking_id,
          title: 'Refund Processed Successfully',
          message: `Your refund of £${refundAmount} GBP for journey ${bookingCode} has been approved and issued to your original payment method. Handled by Staff: ${staffName}. Staff Reason: "${noteDetail}". Trigger Reason: ${processed.reason || 'Booking cancellation or amendment.'}`,
          type: 'REFUND_PROCESSED',
        });
      } catch (nErr) {
        console.warn('Could not create customer refund notification:', nErr.message);
      }

      res.json({
        success: true,
        message: `Refund of £${processed.amount} successfully processed by Staff ${staffName}.`,
        refund: processed,
      });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [P06]: Danh sách đội xe và tài xế
   */
  static async getFleetAndDrivers(req, res) {
    try {
      const vehicles = await VehicleModel.getAll();
      const drivers = await DriverModel.getAll();
      res.json({ success: true, vehicles, drivers });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [P08]: Báo cáo độ phổ biến của xe và mức độ trung thành của khách hàng
   */
  static async getPopularityAndLoyaltyReports(req, res) {
    try {
      const vehiclePopularity = await BookingModel.getVehiclePopularity();
      const customerLoyalty = await BookingModel.getCustomerLoyalty();

      res.json({
        success: true,
        vehiclePopularity,
        popularVehicles: vehiclePopularity,
        customerLoyalty,
        loyalCustomers: customerLoyalty,
      });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [Epic 1]: Xem danh sách thắc mắc của khách hàng
   */
  static async getEnquiries(req, res) {
    try {
      const enquiries = await EnquiryModel.getAll();
      res.json({ success: true, count: enquiries.length, enquiries });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [Epic 1]: Nhân viên trả lời thắc mắc (Gửi email thật đến khách hàng)
   */
  static async replyEnquiry(req, res) {
    try {
      const enquiryId = req.params.id;
      const replyContent = (req.body.replyText || req.body.replyMessage || req.body.message || '').trim();
      const staff = req.user;

      if (!replyContent) {
        return res.status(400).json({ success: false, message: 'Reply text cannot be empty.' });
      }

      const staffId = staff ? staff.id : (req.body.staffId || 1);
      let staffName = staff?.name;
      if (!staffName && staffId) {
        try {
          const staffAcc = await AccountModel.findById(staffId);
          if (staffAcc && staffAcc.name) staffName = staffAcc.name;
        } catch (_) {}
      }
      staffName = staffName || 'Operations Staff';

      const enquiry = await EnquiryModel.reply(enquiryId, staffId, replyContent);
      if (!enquiry) return res.status(404).json({ success: false, message: 'Enquiry not found' });

      const finalStaffName = enquiry.staff_name || staffName;
      const enquiryCode = enquiry.reference_code || `ENQ-${String(enquiry.id).padStart(5, '0')}`;
      const replyTimestamp = new Date();

      // Gửi email trả lời khách hàng
      if (typeof sendEnquiryReplyEmail === 'function') {
        sendEnquiryReplyEmail({
          toEmail: enquiry.email,
          customerName: enquiry.name,
          enquiryCode,
          subject: enquiry.subject,
          originalMessage: enquiry.message,
          replyContent,
          staffName: finalStaffName,
          repliedAt: replyTimestamp,
          createdAt: enquiry.created_at,
        }).catch(err => console.error('Error sending enquiry reply email:', err));
      } else if (typeof sendEmail === 'function') {
        const emailSubject = `[PrivateHire Cars] Response to enquiry ${enquiryCode}: ${enquiry.subject || 'Customer Support'}`;
        const replyTime = typeof formatEmailDateTime === 'function' ? formatEmailDateTime(replyTimestamp) : new Date().toLocaleString('en-GB');
        sendEmail({
          toEmail: enquiry.email,
          subject: emailSubject,
          textContent: `Hello ${enquiry.name || 'Valued Customer'},\n\nStaff Response:\n${replyContent}\n\nReplied by: ${finalStaffName} at ${replyTime}\nPrivateHire Cars London`,
          htmlContent: `<p>Dear ${enquiry.name || 'Valued Customer'},</p><p>Staff response: ${replyContent}</p><p>Replied by: ${finalStaffName} at ${replyTime}</p>`,
        }).catch(err => console.error('Error sending enquiry reply email:', err));
      }

      res.json({
        success: true,
        message: `Reply recorded and dispatched to ${enquiry.email}.`,
        enquiry: {
          ...enquiry,
          reference_code: enquiryCode,
          customer_name: enquiry.name,
          reply_email: enquiry.email,
          staff_name: finalStaffName,
        },
      });
    } catch (error) {
      console.error('Error replying to enquiry:', error);
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [SCRUM-22]: Tra cứu tính khả dụng của xe và tài xế (Staff Availability & Quote Search)
   */
  static async checkAvailability(req, res) {
    try {
      const pickupTime = req.query.pickupTime;
      const service = req.query.service || req.query.serviceName || 'Airport transfer';
      const passengerCount = req.query.passengerCount || req.query.passengers || 1;
      const channel = req.query.channel || 'TELEPHONE';
      const count = parseInt(passengerCount, 10) || 1;
      const capacity = count > 4 ? 7 : 4;
      const pickupDate = pickupTime ? new Date(pickupTime) : new Date();

      let baseFare = 45.00;
      let durationMinutes = 90;
      let serviceName = service;

      try {
        const quote = await ServiceModel.calculateFareAndDuration(service, capacity);
        if (quote) {
          baseFare = quote.fixedFare;
          durationMinutes = quote.occupiedDurationMinutes;
          serviceName = quote.serviceName;
        }
      } catch (_) {}

      const availableVehicles = await VehicleModel.getAvailableVehicles({
        capacity,
        pickupTime: pickupDate,
        durationMinutes,
      });

      const start = pickupDate;
      const end = new Date(start.getTime() + durationMinutes * 60 * 1000);

      const db = require('../config/db');
      const busyDriversRes = await db.query(
        `SELECT driver_id, pickup_time, occupied_duration_minutes
         FROM bookings
         WHERE driver_id IS NOT NULL AND status IN ('ASSIGNED', 'ENROUTE')`
      );

      const busyDriverIds = new Set();
      for (const b of busyDriversRes.rows) {
        const bStart = new Date(b.pickup_time);
        const bDuration = (parseInt(b.occupied_duration_minutes, 10) || 60) * 60 * 1000;
        const bEnd = new Date(bStart.getTime() + bDuration);

        if (start < bEnd && end > bStart) {
          busyDriverIds.add(b.driver_id);
        }
      }

      const allActiveDrivers = await DriverModel.getActiveDrivers();
      const availableDrivers = allActiveDrivers.filter(d => !busyDriverIds.has(d.id));

      res.json({
        success: true,
        baseFare: parseFloat(baseFare),
        quote: {
          serviceName,
          passengerCount: count,
          vehicleCapacity: capacity,
          occupiedDurationMinutes: durationMinutes,
          baseFare: parseFloat(baseFare),
          channel,
          currency: 'GBP',
          automaticOnlineDiscount: 0.00,
          finalFare: parseFloat(baseFare),
        },
        availableVehicles,
        availableDrivers,
      });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [SCRUM-25]: Quản trị xe minicab (Add Vehicle)
   */
  static async addVehicle(req, res) {
    try {
      const { regNumber, makeModel, colour, capacity = 4, status = 'ACTIVE', driverId } = req.body;
      if (!regNumber || !makeModel || !colour) {
        return res.status(400).json({ success: false, message: 'Registration number, make/model and colour are required' });
      }

      const cap = parseInt(capacity, 10);
      if (cap !== 4 && cap !== 7) {
        return res.status(400).json({ success: false, message: 'Vehicle capacity must be strictly 4 or 7' });
      }

      const vehicle = await VehicleModel.create({
        regNumber,
        makeModel,
        colour,
        capacity: cap,
        status: status || 'ACTIVE',
        driverId: driverId ? parseInt(driverId, 10) : undefined,
      });

      res.status(201).json({ success: true, message: 'Vehicle added to executive fleet with linked chauffeur.', vehicle });
    } catch (error) {
      if (error.code === '23505') {
        return res.status(400).json({ success: false, message: 'Vehicle registration number already exists.' });
      }
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * Cập nhật thông tin xe & trạng thái Active / Unavailable
   */
  static async updateVehicle(req, res) {
    try {
      const vehicleId = parseInt(req.params.id, 10);
      const { regNumber, makeModel, colour, capacity, status, driverId } = req.body;
      const vehicle = await VehicleModel.findById(vehicleId);
      if (!vehicle) return res.status(404).json({ success: false, message: 'Vehicle not found' });

      if (capacity !== undefined && capacity !== null) {
        const cap = parseInt(capacity, 10);
        if (cap !== 4 && cap !== 7) {
          return res.status(400).json({ success: false, message: 'Vehicle capacity must be strictly 4 or 7' });
        }
      }

      let normalizedStatus = undefined;
      if (status !== undefined) {
        if (status === null || String(status).trim() === '') {
          return res.status(400).json({ success: false, message: 'Operational status cannot be empty.' });
        }
        const s = String(status).trim().toUpperCase();
        if (s === 'ACTIVE' || s === 'AVAILABLE') {
          normalizedStatus = 'ACTIVE';
        } else if (s === 'UNAVAILABLE') {
          normalizedStatus = 'UNAVAILABLE';
        } else {
          return res.status(400).json({ success: false, message: 'Invalid operational status. Must be ACTIVE or UNAVAILABLE.' });
        }
      }

      const updated = await VehicleModel.update(vehicleId, {
        regNumber,
        makeModel,
        colour,
        capacity,
        status: normalizedStatus,
        driverId: driverId ? parseInt(driverId, 10) : undefined,
      });

      res.json({ success: true, message: 'Vehicle updated successfully.', vehicle: updated });
    } catch (error) {
      if (error.code === 'VEHICLE_CURRENTLY_HELD' || error.code === 'VEHICLE_CAPACITY_CONFLICT' || error.code === 'INVALID_CAPACITY') {
        return res.status(400).json({ success: false, code: error.code, message: error.message });
      }
      res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  /**
   * Phân công tài xế cho xe
   */
  static async assignVehicleDriver(req, res) {
    try {
      const vehicleId = parseInt(req.params.id, 10);
      const { driverId } = req.body;
      if (!driverId) {
        return res.status(400).json({ success: false, message: 'driverId is required' });
      }

      const vehicle = await VehicleModel.assignDriver(vehicleId, parseInt(driverId, 10));
      res.json({ success: true, message: 'Chauffeur successfully assigned to vehicle.', vehicle });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * [SCRUM-26]: Quản trị tài xế (Add Driver)
   */
  static async addDriver(req, res) {
    try {
      const { name, telephone, referenceNumber, status = 'ACTIVE' } = req.body;
      if (!name || !telephone || !referenceNumber) {
        return res.status(400).json({ success: false, message: 'Name, telephone and reference number are required' });
      }

      const driverCode = 'DRV-' + Math.floor(100 + Math.random() * 900);
      const driver = await DriverModel.create({
        driverCode,
        name,
        telephone,
        referenceNumber,
        status: status || 'ACTIVE',
      });

      res.status(201).json({ success: true, message: 'Licensed chauffeur added to system.', driver });
    } catch (error) {
      if (error.code === '23505') {
        return res.status(400).json({ success: false, message: 'Driver reference number already exists.' });
      }
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * Cập nhật thông tin tài xế & trạng thái Active / Unavailable
   */
  static async updateDriver(req, res) {
    try {
      const driverId = parseInt(req.params.id, 10);
      const { name, telephone, referenceNumber, status } = req.body;
      const driver = await DriverModel.findById(driverId);
      if (!driver) return res.status(404).json({ success: false, message: 'Driver not found' });

      let normalizedStatus = undefined;
      if (status !== undefined) {
        if (status === null || String(status).trim() === '') {
          return res.status(400).json({ success: false, message: 'Operational status cannot be empty.' });
        }
        const s = String(status).trim().toUpperCase();
        if (s === 'ACTIVE' || s === 'AVAILABLE') {
          normalizedStatus = 'ACTIVE';
        } else if (s === 'UNAVAILABLE') {
          normalizedStatus = 'UNAVAILABLE';
        } else {
          return res.status(400).json({ success: false, message: 'Invalid operational status. Must be ACTIVE or UNAVAILABLE.' });
        }
      }

      const updated = await DriverModel.update(driverId, { name, telephone, referenceNumber, status: normalizedStatus });
      res.json({ success: true, message: 'Chauffeur updated successfully.', driver: updated });
    } catch (error) {
      if (error.code === 'DRIVER_CURRENTLY_HELD') {
        return res.status(400).json({ success: false, code: error.code, message: error.message });
      }
      res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  /**
   * Xác thực mã giảm giá cho màn hình Phone Booking Desk
   */
  static async verifyPromoCode(req, res) {
    try {
      const { code, customerId } = req.body;
      if (!code || !code.trim()) {
        return res.status(400).json({ success: false, message: 'Please provide a promo or voucher code.' });
      }
      const incomingCode = code.trim().toUpperCase();
      const offer = await SpecialOfferModel.findByCode(incomingCode);

      if (!offer) {
        return res.status(400).json({
          success: false,
          valid: false,
          code: 'VOUCHER_NOT_FOUND',
          message: 'Voucher code does not exist.',
        });
      }

      if (offer.is_used) {
        return res.status(400).json({
          success: false,
          valid: false,
          code: 'VOUCHER_ALREADY_USED',
          message: 'You have already used this voucher code.',
        });
      }

      if (offer.account_id) {
        if (!customerId) {
          return res.status(403).json({
            success: false,
            valid: false,
            code: 'AUTH_REQUIRED_FOR_VOUCHER',
            message: 'This voucher code is assigned to a specific customer account.',
          });
        }
        if (parseInt(offer.account_id, 10) !== parseInt(customerId, 10)) {
          return res.status(403).json({
            success: false,
            valid: false,
            code: 'OFFER_DIFFERENT_CUSTOMER',
            message: 'You are not eligible to use this voucher code. This code belongs to another account.',
          });
        }
      }

      return res.json({
        success: true,
        valid: true,
        discountAmount: parseFloat(offer.discount_amount),
        code: offer.code,
        message: `Special voucher applied! £${parseFloat(offer.discount_amount).toFixed(2)} discount.`,
      });
    } catch (error) {
      console.error('Error verifying promo code:', error);
      res.status(500).json({ success: false, message: 'Internal server error validating promo code.' });
    }
  }

  /**
   * Lấy danh sách mã giảm giá / vouchers thuộc sở hữu của một khách hàng cụ thể
   */
  static async getCustomerVouchers(req, res) {
    try {
      const customerId = req.params.id;
      if (!customerId) {
        return res.status(400).json({ success: false, message: 'Customer ID is required.' });
      }

      const customer = await AccountModel.findById(customerId);
      if (!customer) {
        return res.status(404).json({ success: false, message: 'Customer account not found.' });
      }

      const vouchers = await SpecialOfferModel.awardMilestoneLoyaltyOffers(customerId, customer, { sendEmail: false });
      const activeVouchers = vouchers.filter(v => !v.is_used);

      res.status(200).json({
        success: true,
        customerId: customer.id,
        customerName: customer.name,
        count: vouchers.length,
        activeCount: activeVouchers.length,
        vouchers,
        activeVouchers,
      });
    } catch (error) {
      console.error('Error in getCustomerVouchers:', error);
      res.status(500).json({ success: false, message: 'Server error retrieving customer vouchers', error: error.message });
    }
  }

  /**
   * Lấy danh sách toàn bộ tài khoản với đầy đủ thông tin các fields trong database
   */
  static async getAllAccounts(req, res) {
    try {
      const accounts = await AccountModel.findAll();
      res.status(200).json({
        success: true,
        count: accounts.length,
        accounts,
        data: accounts,
      });
    } catch (error) {
      console.error('Error in getAllAccounts:', error);
      res.status(500).json({ success: false, message: 'Server error retrieving accounts', error: error.message });
    }
  }

  /**
   * Chỉnh sửa quyền (role) của tài khoản - CHỈ DÀNH CHO ADMIN
   */
  static async updateAccountRole(req, res) {
    try {
      const { id } = req.params;
      const { role } = req.body;

      // 1. Kiểm tra quyền của người gửi request: Phải có role ADMIN hoặc thuộc danh sách Admin Emails
      const requesterRole = (req.user && req.user.role ? req.user.role.toUpperCase() : '');
      const requesterEmail = (req.user && req.user.email ? req.user.email.toLowerCase() : '');
      const adminEmails = ['longhvn2006@gmail.com', 'nguyennhanduc20345@gmail.com'];
      const isAdmin = requesterRole === 'ADMIN' || adminEmails.includes(requesterEmail);

      if (!isAdmin) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN_ADMIN_ONLY',
          message: 'Access denied: Only users with the ADMIN role can modify account roles.',
        });
      }

      // 2. Validate role mới
      const validRoles = ['CUSTOMER', 'STAFF', 'ADMIN'];
      const targetRole = (role || '').toUpperCase().trim();
      if (!validRoles.includes(targetRole)) {
        return res.status(400).json({
          success: false,
          message: `Invalid role "${role}". Allowed roles are: ${validRoles.join(', ')}`,
        });
      }

      // 3. Cập nhật role vào PostgreSQL
      const updatedAccount = await AccountModel.updateRole(id, targetRole);
      if (!updatedAccount) {
        return res.status(404).json({ success: false, message: 'Account not found' });
      }

      res.status(200).json({
        success: true,
        message: `Account #${id} role successfully updated to ${targetRole}.`,
        account: updatedAccount,
      });
    } catch (error) {
      console.error('Error updating account role:', error);
      res.status(500).json({ success: false, message: error.message });
    }
  }
}

module.exports = StaffController;

