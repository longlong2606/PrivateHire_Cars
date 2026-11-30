const db = require('../config/db');

class VehicleModel {
  static async getAll() {
    const res = await db.query(`
      SELECT v.*, 
             d.name AS driver_name, 
             d.driver_code, 
             d.telephone AS driver_phone, 
             d.reference_number AS driver_ref,
             d.status AS driver_status
      FROM vehicles v
      LEFT JOIN drivers d ON v.driver_id = d.id
      ORDER BY v.id ASC
    `);
    return res.rows;
  }

  static async findById(id) {
    const res = await db.query(`
      SELECT v.*, 
             d.name AS driver_name, 
             d.driver_code, 
             d.telephone AS driver_phone, 
             d.reference_number AS driver_ref,
             d.status AS driver_status
      FROM vehicles v
      LEFT JOIN drivers d ON v.driver_id = d.id
      WHERE v.id = $1
    `, [id]);
    return res.rows[0] || null;
  }

  /**
   * P02 & Requirement 3 Availability Check:
   * Vehicle and Driver are unavailable if they have an overlapping Confirmed, Assigned, or EnRoute booking.
   * Pending does not reserve a vehicle or driver.
   * Cancelled and past completed journeys do not block.
   * Contiguous journeys allowed (start of next = end of prev).
   */
  static async getAvailableVehicles({ capacity = 4, pickupTime = new Date(), durationMinutes = 60, excludeBookingId = null }) {
    const start = new Date(pickupTime);
    const end = new Date(start.getTime() + durationMinutes * 60 * 1000);

    const vehiclesRes = await db.query(`
      SELECT v.*, 
             d.name AS driver_name, 
             d.driver_code, 
             d.telephone AS driver_phone, 
             d.reference_number AS driver_ref,
             d.status AS driver_status
      FROM vehicles v
      LEFT JOIN drivers d ON v.driver_id = d.id
      WHERE v.status = $1 AND v.capacity >= $2 
      ORDER BY v.capacity ASC, v.id ASC
    `, ['ACTIVE', capacity]);

    let querySql = `
      SELECT id, vehicle_id, driver_id, requested_driver_id, pickup_time, occupied_duration_minutes, status
      FROM bookings 
      WHERE status IN ('CONFIRMED', 'ASSIGNED', 'ENROUTE')
    `;
    const params = [];
    if (excludeBookingId) {
      querySql += ` AND id != $1`;
      params.push(excludeBookingId);
    }
    const activeBookings = await db.query(querySql, params);

    const conflictingVehicleIds = new Set();
    const conflictingDriverIds = new Set();

    for (const b of activeBookings.rows) {
      const bStart = new Date(b.pickup_time);
      const bDuration = (parseInt(b.occupied_duration_minutes, 10) || 60) * 60 * 1000;
      const bEnd = new Date(bStart.getTime() + bDuration);

      // Half-open interval: [start, end) overlaps [bStart, bEnd) iff start < bEnd && end > bStart
      if (start < bEnd && end > bStart) {
        if (b.vehicle_id) conflictingVehicleIds.add(parseInt(b.vehicle_id, 10));
        const heldDriver = b.status === 'CONFIRMED'
          ? (b.requested_driver_id || b.driver_id)
          : (b.driver_id || b.requested_driver_id);
        if (heldDriver) conflictingDriverIds.add(parseInt(heldDriver, 10));
      }
    }

    return vehiclesRes.rows.filter(v => {
      // Driver must be ACTIVE
      if (v.driver_status && v.driver_status !== 'ACTIVE') return false;
      // Vehicle cannot be conflicting
      if (conflictingVehicleIds.has(v.id)) return false;
      // Driver cannot be conflicting
      if (v.driver_id && conflictingDriverIds.has(parseInt(v.driver_id, 10))) return false;
      return true;
    });
  }

  /**
   * Create vehicle and ensure it is linked to at least 1 driver
   */
  static async create({ regNumber, makeModel, colour, capacity = 4, status = 'ACTIVE', driverId }) {
    let resolvedDriverId = driverId;
    if (!resolvedDriverId) {
      // Auto-assign to an active driver to guarantee every vehicle has at least 1 driver
      const freeDriver = await db.query("SELECT id FROM drivers WHERE status = 'ACTIVE' ORDER BY id ASC LIMIT 1");
      if (freeDriver.rows.length > 0) {
        resolvedDriverId = freeDriver.rows[0].id;
      }
    }

    const sql = `
      INSERT INTO vehicles (reg_number, make_model, colour, capacity, status, driver_id)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `;
    const res = await db.query(sql, [
      regNumber.trim().toUpperCase(),
      makeModel.trim(),
      colour.trim(),
      capacity,
      status,
      resolvedDriverId,
    ]);
    const newVehicle = res.rows[0];

    if (resolvedDriverId) {
      await db.query(
        `INSERT INTO vehicle_drivers (vehicle_id, driver_id, is_primary)
         VALUES ($1, $2, TRUE)
         ON CONFLICT (vehicle_id, driver_id) DO NOTHING`,
        [newVehicle.id, resolvedDriverId]
      );
    }

    return this.findById(newVehicle.id);
  }

  static async assignDriver(vehicleId, driverId) {
    await db.query('UPDATE vehicles SET driver_id = $1 WHERE id = $2', [driverId, vehicleId]);
    await db.query(
      `INSERT INTO vehicle_drivers (vehicle_id, driver_id, is_primary)
       VALUES ($1, $2, TRUE)
       ON CONFLICT (vehicle_id, driver_id) DO NOTHING`,
      [vehicleId, driverId]
    );
    return this.findById(vehicleId);
  }

  static async updateStatus(id, status) {
    if (!status || String(status).trim() === '') {
      const err = new Error('Vehicle status cannot be empty.');
      err.statusCode = 400;
      throw err;
    }
    const s = String(status).trim().toUpperCase();
    const normalized = (s === 'AVAILABLE' || s === 'ACTIVE') ? 'ACTIVE' : (s === 'UNAVAILABLE' ? 'UNAVAILABLE' : null);
    if (!normalized) {
      const err = new Error('Invalid vehicle status. Must be ACTIVE or UNAVAILABLE.');
      err.statusCode = 400;
      throw err;
    }
    if (normalized === 'UNAVAILABLE') {
      const activeRes = await db.query(`
        SELECT id, booking_code, status, pickup_time, occupied_duration_minutes 
        FROM bookings 
        WHERE vehicle_id = $1
          AND status IN ('CONFIRMED', 'ASSIGNED', 'ENROUTE')
      `, [id]);
      const now = Date.now();
      const isHeld = activeRes.rows.some(b => {
        const start = new Date(b.pickup_time).getTime();
        const duration = (parseInt(b.occupied_duration_minutes, 10) || 60) * 60 * 1000;
        return (start + duration) >= now;
      });
      if (isHeld) {
        const err = new Error('Cannot set vehicle to UNAVAILABLE while reserved or assigned to active or upcoming journeys.');
        err.code = 'VEHICLE_CURRENTLY_HELD';
        throw err;
      }
    }
    const res = await db.query('UPDATE vehicles SET status = $1 WHERE id = $2 RETURNING *', [normalized, id]);
    return res.rows[0];
  }

  static async update(id, { regNumber, makeModel, colour, capacity, status, driverId }) {
    let normalizedStatus = undefined;
    if (status !== undefined && status !== null) {
      const s = String(status).trim().toUpperCase();
      if (!s) {
        const err = new Error('Vehicle status cannot be empty.');
        err.statusCode = 400;
        throw err;
      }
      if (s === 'ACTIVE' || s === 'AVAILABLE') {
        normalizedStatus = 'ACTIVE';
      } else if (s === 'UNAVAILABLE') {
        normalizedStatus = 'UNAVAILABLE';
      } else {
        const err = new Error('Invalid vehicle status. Must be ACTIVE or UNAVAILABLE.');
        err.statusCode = 400;
        throw err;
      }
    }

    if (normalizedStatus === 'UNAVAILABLE') {
      const activeRes = await db.query(`
        SELECT id, booking_code, status, pickup_time, occupied_duration_minutes 
        FROM bookings 
        WHERE vehicle_id = $1
          AND status IN ('CONFIRMED', 'ASSIGNED', 'ENROUTE')
      `, [id]);
      const now = Date.now();
      const isHeld = activeRes.rows.some(b => {
        const start = new Date(b.pickup_time).getTime();
        const duration = (parseInt(b.occupied_duration_minutes, 10) || 60) * 60 * 1000;
        return (start + duration) >= now;
      });
      if (isHeld) {
        const err = new Error('Cannot set vehicle to UNAVAILABLE while reserved or assigned to active or upcoming journeys.');
        err.code = 'VEHICLE_CURRENTLY_HELD';
        throw err;
      }
    }

    if (capacity !== undefined && capacity !== null) {
      const newCap = parseInt(capacity, 10);
      if (newCap !== 4 && newCap !== 7) {
        const err = new Error('Vehicle capacity must be strictly 4 or 7.');
        err.statusCode = 400;
        err.code = 'INVALID_CAPACITY';
        throw err;
      }

      // Check if vehicle is currently assigned to active or upcoming bookings that conflict with new capacity
      const activeBookingsRes = await db.query(`
        SELECT id, booking_code, status, pickup_time, occupied_duration_minutes, passenger_count, vehicle_capacity 
        FROM bookings 
        WHERE vehicle_id = $1
          AND status IN ('CONFIRMED', 'ASSIGNED', 'ENROUTE', 'PENDING')
      `, [id]);

      const now = Date.now();
      const conflictingBooking = activeBookingsRes.rows.find(b => {
        const start = new Date(b.pickup_time).getTime();
        const duration = (parseInt(b.occupied_duration_minutes, 10) || 60) * 60 * 1000;
        const isUpcomingOrActive = (start + duration) >= now;
        if (!isUpcomingOrActive) return false;

        const pax = parseInt(b.passenger_count, 10) || 1;
        const reqCap = parseInt(b.vehicle_capacity, 10) || pax;
        return pax > newCap || reqCap > newCap;
      });

      if (conflictingBooking) {
        const pax = parseInt(conflictingBooking.passenger_count, 10) || 1;
        const reqCap = parseInt(conflictingBooking.vehicle_capacity, 10) || pax;
        const reason = pax > newCap
          ? `has ${pax} passengers, exceeding the new capacity of ${newCap} seats`
          : `requires a ${reqCap}-passenger vehicle tier, exceeding the new capacity of ${newCap} seats`;
        const err = new Error(`Cannot change vehicle capacity to ${newCap} seats: Vehicle is assigned to active or upcoming booking #${conflictingBooking.booking_code} which ${reason}.`);
        err.statusCode = 400;
        err.code = 'VEHICLE_CAPACITY_CONFLICT';
        throw err;
      }
    }

    const sql = `
      UPDATE vehicles
      SET reg_number = COALESCE($1, reg_number),
          make_model = COALESCE($2, make_model),
          colour = COALESCE($3, colour),
          capacity = COALESCE($4, capacity),
          status = COALESCE($5, status),
          driver_id = COALESCE($6, driver_id)
      WHERE id = $7
      RETURNING *
    `;
    await db.query(sql, [
      regNumber ? regNumber.trim().toUpperCase() : null,
      makeModel ? makeModel.trim() : null,
      colour ? colour.trim() : null,
      capacity ? parseInt(capacity, 10) : null,
      normalizedStatus !== undefined ? normalizedStatus : null,
      driverId || null,
      id
    ]);
    return this.findById(id);
  }
}

module.exports = VehicleModel;
