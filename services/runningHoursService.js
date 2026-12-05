const { pool } = require('../config/database');

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

function formatWibDate(date) {
  const d = new Date(date.getTime() + WIB_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function formatWibDatetime(date) {
  const d = new Date(date.getTime() + WIB_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function parseNullableInt(raw) {
  if (raw === undefined || raw === null) return null;
  const val = Array.isArray(raw) ? raw[0] : raw;
  const parsed = parseInt(val, 10);
  return Number.isNaN(parsed) ? null : parsed;
}

class RunningHoursService {
  constructor() {
    this.latestRh = new Map();
    this.timerId = null;
  }

  initMachines(machines = []) {
    for (const machine of machines) {
      this.latestRh.set(machine.id, {
        h_rh: null,
        m_rh: null,
        h_rh1: null,
        m_rh1: null,
        h_rh2: null,
        m_rh2: null,
        h_rh3: null,
        m_rh3: null,
        h_rh4: null,
        m_rh4: null,
        lastReceivedAt: null
      });
    }
  }

  /**
   * Updates in-memory latest Running Hours telemetry from RH_D<n> MQTT topic.
   * Running hours are cumulative lifetime counters and are never reset.
   */
  updateRunningHours(machineConfig, payload, receivedAt = new Date()) {
    const d = payload?.d || payload;
    if (!d || typeof d !== 'object') return;

    const machineId = machineConfig.id;
    const prev = this.latestRh.get(machineId) || {};

    const h_rh = parseNullableInt(d.H_RH ?? d.h_rh) ?? prev.h_rh ?? null;
    const m_rh = parseNullableInt(d.M_RH ?? d.m_rh) ?? prev.m_rh ?? null;

    this.latestRh.set(machineId, {
      h_rh,
      m_rh,
      h_rh1: parseNullableInt(d.H_RH1 ?? d.h_rh1) ?? prev.h_rh1 ?? null,
      m_rh1: parseNullableInt(d.M_RH1 ?? d.m_rh1) ?? prev.m_rh1 ?? null,
      h_rh2: parseNullableInt(d.H_RH2 ?? d.h_rh2) ?? prev.h_rh2 ?? null,
      m_rh2: parseNullableInt(d.M_RH2 ?? d.m_rh2) ?? prev.m_rh2 ?? null,
      h_rh3: parseNullableInt(d.H_RH3 ?? d.h_rh3) ?? prev.h_rh3 ?? null,
      m_rh3: parseNullableInt(d.M_RH3 ?? d.m_rh3) ?? prev.m_rh3 ?? null,
      h_rh4: parseNullableInt(d.H_RH4 ?? d.h_rh4) ?? prev.h_rh4 ?? null,
      m_rh4: parseNullableInt(d.M_RH4 ?? d.m_rh4) ?? prev.m_rh4 ?? null,
      lastReceivedAt: receivedAt
    });
  }

  /**
   * Saves daily Running Hours snapshot for all active machines into `running_hours`.
   */
  async saveDailyRunningHours(machines = [], now = new Date()) {
    const logDate = formatWibDate(now);
    console.log(`[RH] Running daily 08:00 WIB Running Hours snapshot for ${logDate}...`);

    for (const machine of machines) {
      const data = this.latestRh.get(machine.id);
      const hasData = data && data.h_rh !== null && data.m_rh !== null;

      const hRh = hasData ? data.h_rh : 0;
      const mRh = hasData ? data.m_rh : 0;
      const totalHours = Number((hRh + mRh / 60).toFixed(2));
      const status = hasData ? 'NORMAL' : 'TIDAK ADA DATA';
      const machineTs = data?.lastReceivedAt ? formatWibDatetime(data.lastReceivedAt) : null;

      try {
        await pool.query(
          `INSERT INTO running_hours
            (machine_id, log_date, h_rh, m_rh, h_rh1, m_rh1, h_rh2, m_rh2, h_rh3, m_rh3, h_rh4, m_rh4, total_hours, status, machine_ts)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
            h_rh = VALUES(h_rh),
            m_rh = VALUES(m_rh),
            h_rh1 = VALUES(h_rh1),
            m_rh1 = VALUES(m_rh1),
            h_rh2 = VALUES(h_rh2),
            m_rh2 = VALUES(m_rh2),
            h_rh3 = VALUES(h_rh3),
            m_rh3 = VALUES(m_rh3),
            h_rh4 = VALUES(h_rh4),
            m_rh4 = VALUES(m_rh4),
            total_hours = VALUES(total_hours),
            status = VALUES(status),
            machine_ts = VALUES(machine_ts)`,
          [
            machine.id,
            logDate,
            hRh,
            mRh,
            hasData ? data.h_rh1 : null,
            hasData ? data.m_rh1 : null,
            hasData ? data.h_rh2 : null,
            hasData ? data.m_rh2 : null,
            hasData ? data.h_rh3 : null,
            hasData ? data.m_rh3 : null,
            hasData ? data.h_rh4 : null,
            hasData ? data.m_rh4 : null,
            totalHours,
            status,
            machineTs
          ]
        );

        console.log(`[RH] [${machine.id}] Saved daily RH for ${logDate}: ${hRh}h ${mRh}m (Total: ${totalHours}h, Status: ${status})`);
      } catch (err) {
        console.error(`[RH] [${machine.id}] Failed to save daily Running Hours:`, err.message);
      }
    }
  }

  /**
   * Schedules daily Running Hours save every day at 08:00:00 WIB.
   */
  scheduleDailyRunningHours(machines = []) {
    const nowMs = Date.now();
    const nowWib = new Date(nowMs + WIB_OFFSET_MS);

    let targetMs =
      Date.UTC(
        nowWib.getUTCFullYear(),
        nowWib.getUTCMonth(),
        nowWib.getUTCDate(),
        8, 0, 0, 200
      ) - WIB_OFFSET_MS;

    if (targetMs <= nowMs) {
      targetMs += 24 * 60 * 60 * 1000;
    }

    const msUntilTarget = targetMs - nowMs;
    const nextRunStr = formatWibDatetime(new Date(targetMs));
    console.log(`[RH] Next daily Running Hours snapshot scheduled for ${nextRunStr} WIB (in ${Math.round(msUntilTarget / 1000)}s).`);

    if (this.timerId) clearTimeout(this.timerId);
    this.timerId = setTimeout(async () => {
      await this.saveDailyRunningHours(machines);
      this.scheduleDailyRunningHours(machines);
    }, msUntilTarget);
  }
}

module.exports = new RunningHoursService();
