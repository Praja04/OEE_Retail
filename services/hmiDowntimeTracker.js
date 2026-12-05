const { pool } = require('../config/database');

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

function formatWibDatetime(date) {
  const d = new Date(date.getTime() + WIB_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function parseBool(raw) {
  const val = Array.isArray(raw) ? raw[0] : raw;
  return val === true || val === 1 || val === '1' || val === 'true';
}

function parseIntVal(raw) {
  const val = Array.isArray(raw) ? raw[0] : raw;
  const parsed = parseInt(val, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Parses DT_D<n> MQTT payload into structured HMI downtime fields.
 */
function parseDtPayload(payload) {
  const d = payload?.d || payload;
  if (!d || typeof d !== 'object') return null;

  let pbDowntime = null;
  let timeDt = 0;
  let offEngine = false;
  const activeReasons = [];

  for (const [rawKey, rawVal] of Object.entries(d)) {
    const cleanKey = rawKey.trim();

    if (/^pbdowntime/i.test(cleanKey)) {
      pbDowntime = parseBool(rawVal);
    } else if (/^timedt/i.test(cleanKey)) {
      timeDt = parseIntVal(rawVal);
    } else if (/^off\s*engine/i.test(cleanKey)) {
      offEngine = parseBool(rawVal);
    } else {
      if (parseBool(rawVal)) {
        activeReasons.push(cleanKey);
      }
    }
  }

  if (pbDowntime === null) return null;

  return {
    pbDowntime,
    timeDt,
    offEngine,
    reason: activeReasons.length > 0 ? activeReasons.join(', ') : null
  };
}

class HmiDowntimeTracker {
  constructor() {
    this.states = new Map();
    this.queues = new Map();
  }

  initMachines(machines = []) {
    for (const machine of machines) {
      this.states.set(machine.id, {
        prevPbDowntime: false,
        activeEvent: null
      });
    }
  }

  /**
   * Serializes message processing per machine to prevent race conditions on rapid MQTT updates.
   */
  processMessage(machineConfig, payload, receivedAt = new Date()) {
    const machineId = machineConfig.id;
    const prevQueue = this.queues.get(machineId) || Promise.resolve();

    const nextQueue = prevQueue
      .then(() => this._handleMessage(machineConfig, payload, receivedAt))
      .catch((err) => {
        console.error(`[HMI-DT] [${machineId}] Error processing DT message:`, err.message);
      });

    this.queues.set(machineId, nextQueue);
    return nextQueue;
  }

  async _handleMessage(machineConfig, payload, receivedAt) {
    const parsed = parseDtPayload(payload);
    if (!parsed) return;

    const machineId = machineConfig.id;
    let state = this.states.get(machineId);
    if (!state) {
      state = { prevPbDowntime: false, activeEvent: null };
      this.states.set(machineId, state);
    }

    const { pbDowntime, timeDt, offEngine, reason } = parsed;

    if (pbDowntime && !state.activeEvent) {
      // Transition: false -> true (Operator pressed DOWNTIME ON)
      const startMysql = formatWibDatetime(receivedAt);

      const [res] = await pool.query(
        `INSERT INTO downtime_hmi (machine_id, reason, off_engine, start_time, plc_duration_minutes, actual_duration_seconds, status)
         VALUES (?, ?, ?, ?, ?, 0, 'ONGOING')`,
        [machineId, reason, offEngine ? 1 : 0, startMysql, timeDt]
      );

      state.activeEvent = {
        id: res.insertId,
        startTime: receivedAt,
        reason,
        offEngine,
        plcDurationMinutes: timeDt
      };

      console.log(`[HMI-DT] [${machineId}] Downtime ON at ${startMysql} WIB (Reason: ${reason || 'Belum dipilih'}, TimeDT: ${timeDt} min, ID: ${res.insertId})`);
    } else if (pbDowntime && state.activeEvent) {
      // Ongoing: update DB only if reason, offEngine, or plcDurationMinutes changed
      const updatedReason = reason || state.activeEvent.reason;
      const updatedOffEngine = offEngine;
      const updatedPlcDuration = timeDt;

      const hasChanged =
        updatedReason !== state.activeEvent.reason ||
        updatedOffEngine !== state.activeEvent.offEngine ||
        updatedPlcDuration !== state.activeEvent.plcDurationMinutes;

      if (hasChanged) {
        const actualSec = Math.max(0, Math.round((receivedAt.getTime() - state.activeEvent.startTime.getTime()) / 1000));
        await pool.query(
          `UPDATE downtime_hmi
           SET reason = ?, off_engine = ?, plc_duration_minutes = ?, actual_duration_seconds = ?
           WHERE id = ?`,
          [updatedReason, updatedOffEngine ? 1 : 0, updatedPlcDuration, actualSec, state.activeEvent.id]
        );

        state.activeEvent.reason = updatedReason;
        state.activeEvent.offEngine = updatedOffEngine;
        state.activeEvent.plcDurationMinutes = updatedPlcDuration;

        console.log(`[HMI-DT] [${machineId}] Downtime UPDATED (ID: ${state.activeEvent.id}, Reason: ${updatedReason || 'Belum dipilih'}, TimeDT: ${updatedPlcDuration} min)`);
      }
    } else if (!pbDowntime && state.activeEvent) {
      // Transition: true -> false (Operator pressed DOWNTIME OFF)
      const endMysql = formatWibDatetime(receivedAt);
      const actualSec = Math.max(0, Math.round((receivedAt.getTime() - state.activeEvent.startTime.getTime()) / 1000));
      const finalReason = reason || state.activeEvent.reason || null;
      const finalOffEngine = (offEngine || state.activeEvent.offEngine) ? 1 : 0;
      const finalPlcDuration = timeDt > 0 ? timeDt : state.activeEvent.plcDurationMinutes;

      await pool.query(
        `UPDATE downtime_hmi
         SET end_time = ?, reason = ?, off_engine = ?, plc_duration_minutes = ?, actual_duration_seconds = ?, status = 'COMPLETED'
         WHERE id = ?`,
        [endMysql, finalReason, finalOffEngine, finalPlcDuration, actualSec, state.activeEvent.id]
      );

      console.log(`[HMI-DT] [${machineId}] Downtime OFF at ${endMysql} WIB (ID: ${state.activeEvent.id}, Reason: ${finalReason || '-'}, PLC: ${finalPlcDuration} min, Actual: ${actualSec}s)`);
      state.activeEvent = null;
    }

    state.prevPbDowntime = pbDowntime;
  }
}

module.exports = new HmiDowntimeTracker();
module.exports.parseDtPayload = parseDtPayload;
