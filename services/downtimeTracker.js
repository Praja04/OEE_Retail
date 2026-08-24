const { pool } = require('../config/database');

class DowntimeTracker {
  constructor() {
    this.trackerState = new Map();
  }

  /**
   * Helper to format Date to MySQL DATETIME (YYYY-MM-DD HH:mm:ss) in WIB (+7)
   */
  formatMysqlDatetime(date) {
    const wibMs = date.getTime() + (7 * 60 * 60 * 1000);
    const d = new Date(wibMs);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  }

  /**
   * Helper to format Date to HH.mm (e.g. 13.06)
   */
  formatJamLabel(date) {
    const wibMs = date.getTime() + (7 * 60 * 60 * 1000);
    const d = new Date(wibMs);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getUTCHours())}.${pad(d.getUTCMinutes())}`;
  }

  /**
   * Tracks telemetry changes and logs downtime event intervals.
   * Downtime is triggered only when OEE fails to increment for > 75 seconds.
   */
  async processTelemetry(machineConfig, newOee, receivedAt = new Date()) {
    if (newOee === null || newOee === undefined) return;

    const machineId = machineConfig.id;
    let state = this.trackerState.get(machineId);

    if (!state) {
      this.trackerState.set(machineId, {
        lastOeeValue: newOee,
        lastIncrementTime: receivedAt,
        activeDowntime: null
      });
      return;
    }

    const lastOee = state.lastOeeValue;

    try {
      if (newOee > lastOee) {
        // Counter incremented (Machine is running / Uptime)
        state.lastOeeValue = newOee;
        state.lastIncrementTime = receivedAt;

        if (state.activeDowntime) {
          // Close active Downtime Event
          const durationMinutes = Math.max(1, Math.round((receivedAt.getTime() - state.activeDowntime.startTime.getTime()) / 60000));
          const endMysql = this.formatMysqlDatetime(receivedAt);

          await pool.query(
            `UPDATE downtime_events SET end_time = ?, duration_minutes = ?, status = 'COMPLETED' WHERE id = ?`,
            [endMysql, durationMinutes, state.activeDowntime.id]
          );

          console.log(`[DOWNTIME] [${machineId}] Downtime event ENDED at ${this.formatJamLabel(receivedAt)} (Duration: ${durationMinutes} min, ID: ${state.activeDowntime.id})`);
          state.activeDowntime = null;
        }
      } else if (newOee === lastOee) {
        // Counter is flat. Check time passed since last increment.
        const secondsSinceIncrement = (receivedAt.getTime() - state.lastIncrementTime.getTime()) / 1000;

        // Trigger downtime only if > 75 seconds without OEE incrementing
        if (secondsSinceIncrement >= 75) {
          if (!state.activeDowntime) {
            // Start a new Downtime Event
            const startTime = state.lastIncrementTime;
            const jamStart = this.formatJamLabel(startTime);
            const startMysql = this.formatMysqlDatetime(startTime);
            const endMysql = this.formatMysqlDatetime(receivedAt);
            const initialDuration = Math.max(1, Math.round((receivedAt.getTime() - startTime.getTime()) / 60000));

            const [res] = await pool.query(
              `INSERT INTO downtime_events (machine_id, start_time, end_time, duration_minutes, jam_start, status)
               VALUES (?, ?, ?, ?, ?, 'ONGOING')`,
              [machineId, startMysql, endMysql, initialDuration, jamStart]
            );

            state.activeDowntime = {
              id: res.insertId,
              startTime: startTime,
              jamStart: jamStart
            };

            console.log(`[DOWNTIME] [${machineId}] Downtime event STARTED at ${jamStart} (OEE flat at ${newOee} min for ${Math.round(secondsSinceIncrement)}s, ID: ${res.insertId})`);
          } else {
            // Downtime event ongoing -> Update duration & end_time
            const durationMinutes = Math.max(1, Math.round((receivedAt.getTime() - state.activeDowntime.startTime.getTime()) / 60000));
            const endMysql = this.formatMysqlDatetime(receivedAt);

            await pool.query(
              `UPDATE downtime_events SET end_time = ?, duration_minutes = ? WHERE id = ?`,
              [endMysql, durationMinutes, state.activeDowntime.id]
            );
          }
        }
      } else if (newOee < lastOee) {
        // Counter reset (e.g. hourly pulse reset from PLC)
        state.lastOeeValue = newOee;
        state.lastIncrementTime = receivedAt;
      }
    } catch (err) {
      console.error(`[DOWNTIME] [${machineId}] Error processing downtime event:`, err.message);
    }
  }

  /**
   * Resets internal state on explicit machine reset
   */
  resetState(machineId) {
    const state = this.trackerState.get(machineId);
    if (state) {
      state.lastOeeValue = null;
      state.lastIncrementTime = new Date();
    }
  }
}

module.exports = new DowntimeTracker();
