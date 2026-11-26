import { Device as Thinq2Device } from '../thinq2/device'
import { type Connection } from '../homeassistant'
import { type Metadata } from '../thinq'
import WMVEM1825 from './WMVEM1825'
import { SIGNAL_COMPONENT } from './t2_device'

// The appliance sends its door-open event only while idle. Opening the door during a cook sends a
// pause event instead, with this payload byte set; a pause from the Stop key leaves it clear. The
// door-closed event always follows, so the door state recovers. Opening the door after a cook has
// finished is not reported at all: it clears Done exactly like the Stop key does.
const PAUSE_EVENT = Buffer.from('41b20007', 'hex')
const PAUSE_DOOR_OPEN_OFFSET = 5 + 23

// After every cook, repeated every 5 s for about half a minute: the energy the cook used, in Wh, twice.
//
//     41 3e 00 54 00 54 00
//           └─┬─┘ └─┬─┘
//             └ Wh  └ again
//
// Matches 1.62-1.68 kW times the cook time on all eleven captured cooks (27 Wh for 1:00, 84 Wh for 3:00).
const COOK_ENERGY = Buffer.from('413e', 'hex')
const COOK_ENERGY_LEN = 7

// After every cook, twice: a 126-byte summary event. Bytes 74-75 count cooks over the appliance's life; they
// went up by exactly one on each of the eleven captured cooks (866 to 874). Byte 72 repeats the cook's energy
// (cleared in the second copy).
const COOK_SUMMARY = Buffer.from('41b200047e', 'hex')
const COOK_SUMMARY_MARK = Buffer.from('02020000', 'hex')
const COOK_SUMMARY_MARK_OFFSET = 67
const COOK_COUNT_OFFSET = 74
// Bytes 90-93: seconds of cooking over the appliance's life. Each cook adds exactly its length: +120 for
// 2:00, +30 for 0:30, +150 for 2:30, +210 for 3:30 (2026-11-16); 0x001c083b = 1,837,115 s = 510 h.
const COOK_SECONDS_OFFSET = 90

// A 46-byte report, sent every few hours while idle and every few minutes after a cook:
//
//     41 cf 00 2a ... 02 02 00 00 <t> 00 00 00 00
//
// t is a temperature in °F above freezing (°F - 32, i.e. °C × 1.8). Idle, it matched the room within about
// 1 °F on five readings (64-67 °F); back-to-back cooks took it to 93 °F, and it kept rising for ~20 min after
// a cook as the heat soaked in. Where the sensor sits is not known.
const TEMPERATURE_REPORT = Buffer.from('41cf002a', 'hex')
const TEMPERATURE_REPORT_LEN = 46
const TEMPERATURE_MARK = Buffer.from('02020000', 'hex')
const TEMPERATURE_MARK_OFFSET = 36
const TEMPERATURE_OFFSET = 40
const FAHRENHEIT_ZERO = 32

// At every connect: an 81-byte info event with the part number, "WMHES1738" and the firmware date, then the
// appliance's clock, 12-hour, as hours, minutes, seconds after 43 19 00 41. On fourteen connects it was within
// 2 s of local time (the clock is synced from HA daily).
const INFO_EVENT = Buffer.from('41b2000b51', 'hex')
const INFO_MODEL = Buffer.from('WMHES1738', 'ascii')
const INFO_MODEL_OFFSET = 26
const INFO_CLOCK_MARK = Buffer.from('43190041', 'hex')
const INFO_CLOCK_OFFSET = 58

// The Kitchen Timer counts down in every status record, minutes and seconds at rec[22..23], whatever the
// cook state: one 4:00 timer (2026-11-19) went 3:59 to 0:00 a second at a time, through Done and Idle. No cook
// record had them set. The timer's own 50-byte event says what it did, at buf[11]: 1 set, 2 started, 3 rang,
// 0 cleared.
const STATUS_RECORD_LEN = 46
const TIMER_MINUTES_OFFSET = 22
const TIMER_SECONDS_OFFSET = 23
const TIMER_EVENT = Buffer.from('41b2000c2d', 'hex')
const TIMER_EVENT_STATE_OFFSET = 11
const TIMER_RANG = 3

// LG MHES1738F over-the-range microwave. Status records, door events and hood commands match the
// MVEM1825, but the vent fan has five speeds instead of two.
export default class Device extends WMVEM1825 {
    constructor(HA: Connection, thinq: Thinq2Device, meta: Metadata) {
        super(HA, thinq, meta, 5, {
            cook_energy: {
                platform: 'sensor',
                unique_id: '$deviceid-cook_energy',
                state_topic: '$this/cook_energy',
                name: 'Last cook energy',
                icon: 'mdi:lightning-bolt',
                device_class: 'energy',
                unit_of_measurement: 'Wh',
            },
            clock: {
                platform: 'sensor',
                unique_id: '$deviceid-clock',
                state_topic: '$this/clock',
                name: 'Clock at connect',
                icon: 'mdi:clock-outline',
                entity_category: 'diagnostic',
            },
            cook_count: {
                platform: 'sensor',
                unique_id: '$deviceid-cook_count',
                state_topic: '$this/cook_count',
                name: 'Cooks',
                icon: 'mdi:counter',
                state_class: 'total_increasing',
                entity_category: 'diagnostic',
            },
            temperature: {
                platform: 'sensor',
                unique_id: '$deviceid-temperature',
                state_topic: '$this/temperature',
                name: 'Temperature',
                device_class: 'temperature',
                unit_of_measurement: '°F',
                state_class: 'measurement',
            },
            cook_seconds: {
                platform: 'sensor',
                unique_id: '$deviceid-cook_seconds',
                state_topic: '$this/cook_seconds',
                name: 'Last cook length',
                icon: 'mdi:timer-check-outline',
                device_class: 'duration',
                unit_of_measurement: 's',
            },
            timer_remaining: {
                platform: 'sensor',
                unique_id: '$deviceid-timer_remaining',
                state_topic: '$this/timer_remaining',
                name: 'Kitchen timer',
                icon: 'mdi:timer-outline',
                device_class: 'duration',
                unit_of_measurement: 's',
            },
            timer_finished: {
                platform: 'event',
                unique_id: '$deviceid-timer_finished',
                state_topic: '$this/timer_finished',
                name: 'Kitchen timer finished',
                event_types: ['finished'],
            },
            rssi: SIGNAL_COMPONENT,
            cook_hours: {
                platform: 'sensor',
                unique_id: '$deviceid-cook_hours',
                state_topic: '$this/cook_hours',
                name: 'Cooking time',
                icon: 'mdi:timer-sand-complete',
                device_class: 'duration',
                unit_of_measurement: 'h',
                state_class: 'total_increasing',
                entity_category: 'diagnostic',
            },
        })
    }

    // The lifetime cooking seconds from the previous summary. Not persisted: the first cook after a restart
    // reports the lifetime hours but no length.
    private lastCookSeconds?: number

    processAABB(buf: Buffer) {
        const rec =
            buf[0] === 0x41 && buf[1] === 0xec && buf.length === 2 + 2 * STATUS_RECORD_LEN
                ? buf.subarray(2 + STATUS_RECORD_LEN)
                : buf[0] === 0x41 && buf[1] === 0xeb && buf.length === 2 + STATUS_RECORD_LEN
                  ? buf.subarray(2)
                  : undefined
        if (rec) {
            const [m, sec] = [rec[TIMER_MINUTES_OFFSET], rec[TIMER_SECONDS_OFFSET]]
            if (m < 100 && sec < 60) this.publishProperty('timer_remaining', m * 60 + sec)
            // the status record itself is WMVEM1825's
        }
        if (buf.length === 5 + buf[4] && buf.subarray(0, 5).equals(TIMER_EVENT)) {
            if (buf[TIMER_EVENT_STATE_OFFSET] === TIMER_RANG)
                this.HA.publishProperty(this.id, 'timer_finished', JSON.stringify({ event_type: 'finished' }), {
                    retain: false,
                })
            return
        }
        if (
            buf.length === TEMPERATURE_REPORT_LEN &&
            buf.subarray(0, 4).equals(TEMPERATURE_REPORT) &&
            buf.subarray(TEMPERATURE_MARK_OFFSET, TEMPERATURE_MARK_OFFSET + 4).equals(TEMPERATURE_MARK)
        ) {
            this.publishProperty('temperature', buf[TEMPERATURE_OFFSET] + FAHRENHEIT_ZERO)
            return
        }
        if (
            buf.length === COOK_ENERGY_LEN &&
            buf.subarray(0, 2).equals(COOK_ENERGY) &&
            buf.readUInt16BE(2) === buf.readUInt16BE(4)
        ) {
            this.publishProperty('cook_energy', buf.readUInt16BE(2))
            return
        }
        if (
            buf.length === 5 + buf[4] &&
            buf.subarray(0, 5).equals(COOK_SUMMARY) &&
            buf.subarray(COOK_SUMMARY_MARK_OFFSET, COOK_SUMMARY_MARK_OFFSET + 4).equals(COOK_SUMMARY_MARK)
        ) {
            this.publishProperty('cook_count', buf.readUInt16BE(COOK_COUNT_OFFSET))
            const total = buf.readUInt32BE(COOK_SECONDS_OFFSET)
            // The second copy of the summary repeats the total; only an increase is a new cook
            if (this.lastCookSeconds !== undefined && total > this.lastCookSeconds)
                this.publishProperty('cook_seconds', total - this.lastCookSeconds)
            if (this.lastCookSeconds === undefined || total > this.lastCookSeconds) {
                this.lastCookSeconds = total
                this.publishProperty('cook_hours', Math.round(total / 36) / 100)
            }
            return
        }
        if (
            buf.length === 5 + buf[4] &&
            buf.subarray(0, 5).equals(INFO_EVENT) &&
            buf.subarray(INFO_MODEL_OFFSET, INFO_MODEL_OFFSET + INFO_MODEL.length).equals(INFO_MODEL) &&
            buf.subarray(INFO_CLOCK_OFFSET - 4, INFO_CLOCK_OFFSET).equals(INFO_CLOCK_MARK)
        ) {
            const [h, m, sec] = buf.subarray(INFO_CLOCK_OFFSET, INFO_CLOCK_OFFSET + 3)
            if (h <= 12 && m < 60 && sec < 60)
                this.publishProperty('clock', `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`)
            return
        }
        if (buf.length === 5 + buf[4] && buf.subarray(0, 4).equals(PAUSE_EVENT) && buf[PAUSE_DOOR_OPEN_OFFSET] === 1) {
            this.publishProperty('door', 'ON')
            return
        }
        super.processAABB(buf)
    }
}
