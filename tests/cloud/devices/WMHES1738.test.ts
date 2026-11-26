import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import DUT from '@/cloud/devices/WMHES1738'
import type { Metadata } from '@/cloud/thinq'
import { MockHAConnection, MockThinq2Device, buf, hex } from '@/tests/helpers/mocks'

const DEVICE_ID = 'test-id'
const MODEL_ID = 'WMHES1738'
const META: Metadata = { modelId: MODEL_ID, modelName: MODEL_ID, swVersion: '20210927' }

// Real captures from an LG MHES1738F microwave (RTL8711am module, firmware 20210927). Each frame
// was matched to an action on the front panel; fan and light commands were verified live.
const SAMPLE_INITIAL_OFF = buf(
    'AA3441EB003000015500000000000000FF030C000000000000000000000000000000C3000000005300008080808001000000E0BB',
)
// Fan speeds 3 and 5 are outside the MVEM1825's two-speed range.
const SAMPLE_FAN_1_TO_3 = buf(
    'AA6241EC003000015500000000000000FF030C000000000000000000000000000000C3000000005301008080808001000000003000015500000000000000FF030C000000000000000000000000000000C3000000005303008080808001000000C6BB',
)
const SAMPLE_FAN_3_TO_5 = buf(
    'AA6241EC003000015500000000000000FF030C000000000000000000000000000000C3000000005303008080808001000000003000015500000000000000FF030C000000000000000000000000000000C3000000005305008080808001000000C2BB',
)
const SAMPLE_LIGHT_HIGH = buf(
    'AA6241EC003000015500000000000000FF030C000000000000000000000000000000C3000000005300008080808001000000003000015500000000000000FF030C000000000000000000000000000000C3000000005320008080808001000000FABB',
)
const SAMPLE_READY_TO_START = buf(
    'AA6241EC003000015500000000000000FF030C000000000000000000000000000000C3000000005300008080808001000000073000004001000000000000FF030C000000000000000000000000000000C3000100005300008080808001000000D7BB',
)
// Panel: 20 seconds at power level 5, allowed to finish.
const SAMPLE_COOKING_20_SECONDS_POWER_5 = buf(
    'AA6241EC073000004001000000000000FF030C000000000000000000000000000000C3000100005300008080808001000000023000004401000000000500FF030C000014000014000000000000000000C7000100005300018080808001000000F3BB',
)
const SAMPLE_DONE = buf(
    'AA6241EC023000004401000000000500FF030C000001000014000000000000000000C7000100005300018080808001000000053000015500000000000000FF030C000000000000000000000000000000C3000000005300008080808001000000F0BB',
)
// Panel: 1 minute at full power, paused by opening the door with 48 seconds left.
const SAMPLE_PAUSED_AT_48_SECONDS = buf(
    'AA6241EC023000004401000000000A00FF030C000031000100000000000000000000C7000100005300018080808001000000043000004401000000000A00FF030C000030000100000000000000000000C7000100005300018080808001000000A3BB',
)
// Pause events from a 30-second cook: one paused by opening the door, one by the Stop key.
const SAMPLE_PAUSE_EVENT_DOOR = buf(
    'AA0041B200073C0A01030000140000000001000000000A000000000001010100000000000000000000000000000000000000000000000000000000000000010100000047BB',
)
const SAMPLE_PAUSE_EVENT_STOP_KEY = buf(
    'AA0041B200073C0A01030000130000000001000000000A0000000000010100013C0000000000000000000000000000000000000000000000000000000000010100000018BB',
)
const SAMPLE_DOOR_OPEN = buf('AA0041B2000F070A01030000000197BB')
const SAMPLE_DOOR_CLOSED = buf('AA0041B2000F070A01030000000094BB')

function makeDevice() {
    const ha = new MockHAConnection()
    const thinq = new MockThinq2Device(DEVICE_ID, META)
    const dev = new DUT(ha.asConnection(), thinq, META)
    return { ha, thinq, dev }
}

describe(MODEL_ID, () => {
    test('initial status reports idle with both hood controls off', () => {
        const { ha, thinq } = makeDevice()
        thinq.emit('data', SAMPLE_INITIAL_OFF)
        const props = ha.devices[DEVICE_ID].properties

        assert.equal(props.status, 'Idle')
        assert.equal(props.remaining_time, 0)
        assert.equal(props.fan_power, 'OFF')
        assert.equal(props.light_power, 'OFF')
    })

    test('vent fan reports speeds above two', () => {
        const { ha, thinq } = makeDevice()
        thinq.emit('data', SAMPLE_FAN_1_TO_3)
        assert.equal(ha.devices[DEVICE_ID].properties.fan_power, 'ON')
        assert.equal(ha.devices[DEVICE_ID].properties.fan_speed, 3)

        thinq.emit('data', SAMPLE_FAN_3_TO_5)
        assert.equal(ha.devices[DEVICE_ID].properties.fan_speed, 5)
        const components = ha.devices[DEVICE_ID].config?.components as Record<string, Record<string, unknown>>
        assert.equal(components.fan_power.speed_range_max, 5)
    })

    test('light high decodes as level 2', () => {
        const { ha, thinq } = makeDevice()
        thinq.emit('data', SAMPLE_LIGHT_HIGH)
        assert.equal(ha.devices[DEVICE_ID].properties.light_power, 'ON')
        assert.equal(ha.devices[DEVICE_ID].properties.light_level, 2)
        assert.equal(ha.devices[DEVICE_ID].properties.fan_power, 'OFF')
    })

    test('a panel cook goes through ready, cooking and done', () => {
        const { ha, thinq } = makeDevice()
        thinq.emit('data', SAMPLE_READY_TO_START)
        assert.equal(ha.devices[DEVICE_ID].properties.status, 'Ready to start')

        thinq.emit('data', SAMPLE_COOKING_20_SECONDS_POWER_5)
        assert.equal(ha.devices[DEVICE_ID].properties.status, 'Cooking')
        assert.equal(ha.devices[DEVICE_ID].properties.remaining_time, 20)
        assert.equal(ha.devices[DEVICE_ID].properties.power_level, 50)

        thinq.emit('data', SAMPLE_DONE)
        assert.equal(ha.devices[DEVICE_ID].properties.status, 'Done')
        assert.equal(ha.devices[DEVICE_ID].properties.remaining_time, 0)
    })

    test('opening the door mid-cook reports paused with the remaining time', () => {
        const { ha, thinq } = makeDevice()
        thinq.emit('data', SAMPLE_PAUSED_AT_48_SECONDS)
        assert.equal(ha.devices[DEVICE_ID].properties.status, 'Paused')
        assert.equal(ha.devices[DEVICE_ID].properties.remaining_time, 48)
        assert.equal(ha.devices[DEVICE_ID].properties.power_level, 100)
    })

    test('door events publish open and closed states', () => {
        const { ha, thinq } = makeDevice()
        thinq.emit('data', SAMPLE_DOOR_OPEN)
        assert.equal(ha.devices[DEVICE_ID].properties.door, 'ON')
        thinq.emit('data', SAMPLE_DOOR_CLOSED)
        assert.equal(ha.devices[DEVICE_ID].properties.door, 'OFF')
    })

    test('opening the door mid-cook reports the door open until the closed event', () => {
        const { ha, thinq } = makeDevice()
        thinq.emit('data', SAMPLE_DOOR_CLOSED)
        thinq.emit('data', SAMPLE_PAUSE_EVENT_DOOR)
        assert.equal(ha.devices[DEVICE_ID].properties.door, 'ON')

        thinq.emit('data', SAMPLE_DOOR_CLOSED)
        assert.equal(ha.devices[DEVICE_ID].properties.door, 'OFF')
    })

    test('a pause from the Stop key leaves the door closed', () => {
        const { ha, thinq } = makeDevice()
        thinq.emit('data', SAMPLE_DOOR_CLOSED)
        thinq.emit('data', SAMPLE_PAUSE_EVENT_STOP_KEY)
        assert.equal(ha.devices[DEVICE_ID].properties.door, 'OFF')
    })

    test('fan speed commands accept all five speeds and keep the light state', () => {
        const { thinq, dev } = makeDevice()
        thinq.emit('data', SAMPLE_LIGHT_HIGH)
        thinq.resetRecorder()

        dev.setProperty('fan_speed', '5')
        assert.equal(hex(thinq.outbox[0]), 'AA0EF04322040105010280804FBB')

        dev.setProperty('fan_speed', '9')
        assert.equal(hex(thinq.outbox[1]), 'AA0EF04322040105010280804FBB')
    })
})

// After a 3-minute cook at full power, 2026-11-16: the energy report (84 Wh, sent every 5 s for a while) and
// the two copies of the summary event, which carry the lifetime cook count (0x0368 = 872).
const SAMPLE_COOK_ENERGY = buf('AA0B413E005400540089BB')
const SAMPLE_COOK_SUMMARY = buf(
    'AA0041B200047E0A010300000000000000000000000000000001010005414141414100000000000000000000000000000000000000000000000000000000000000000000000202000000540003680010000600000000000F000B0000001C083B2C0000000018000000000000000065006F006F00000000000000000100000000000000000101BB',
)
const SAMPLE_COOK_SUMMARY_SECOND = buf(
    'AA0041B200047E0A010300000000000000000000000000000001010000000000000000000000000000000000000000000000000000000000000000000000000000000000000202000000000003680010000600000000000F000B0000001C083B2A0000000018000000000000000065006F006F000000000000000001000000000000000001E1BB',
)

// The next cook's summary, 2026-11-16 02:40:45 UTC: a 2:00 cook, 56 Wh, cook 873; lifetime seconds 0x001c08b3.
const SAMPLE_NEXT_COOK_SUMMARY = buf(
    'AA0041B200047E0A010300000000000000000000000000000001010003414141000000000000000000000000000000000000000000000000000000000000000000000000000202000000380003690010000600000000000F000B0000001C08B335000000001E000000000000000072007800780000000000000000010000000000000000010EBB',
)
const SAMPLE_NEXT_COOK_SUMMARY_SECOND = buf(
    'AA0041B200047E0A010300000000000000000000000000000001010000000000000000000000000000000000000000000000000000000000000000000000000000000000000202000000000003690010000600000000000F000B0000001C08B333000000001E000000000000000072007800780000000000000000010000000000000000010EBB',
)

// Temperature reports: idle, 2026-11-17 14:06 UTC (0x21 → 65 °F; the living room read 65.1 °F), and 3 min after
// three back-to-back cooks, 2026-11-16 02:44 UTC (0x35 → 85 °F).
const SAMPLE_TEMPERATURE_IDLE = buf(
    'AA0041CF002A0A01030000000000000000000000000000000000000000000000000000010000020200002100000000177ABB',
)
const SAMPLE_TEMPERATURE_AFTER_COOKS = buf(
    'AA0041CF002A0A01030000000000000000000000000000000000000000000000000000010000020200003500000000221BBB',
)

// The info event at connect, 2026-11-16 04:11:13 UTC (8:11:13 PM local): the clock reads 8:11:12.
const SAMPLE_INFO = buf(
    'AA0041B2000B510A01030101A9160300765341413433313135313031574D484553313733380000000000000000000000323032313039323743190041080B0C000100010300000000000001010101010101002C000000001CF1BB',
)

describe(`${MODEL_ID} cook reports`, () => {
    test('publishes the clock from the info event at connect', () => {
        const { ha, thinq } = makeDevice()
        assert.ok((ha.devices[DEVICE_ID].config as { components: Record<string, unknown> }).components.clock)
        thinq.emit('data', SAMPLE_INFO)
        assert.equal(ha.devices[DEVICE_ID].properties.clock, '8:11:12')
    })

    test('publishes the last cook energy and the lifetime cook count', () => {
        const { ha, thinq } = makeDevice()
        const components = (ha.devices[DEVICE_ID].config as { components: Record<string, unknown> }).components
        assert.ok(components.cook_energy)
        assert.ok(components.cook_count)
        assert.ok(components.status)
        thinq.emit('data', SAMPLE_COOK_SUMMARY)
        assert.equal(ha.devices[DEVICE_ID].properties.cook_count, 872)
        thinq.emit('data', SAMPLE_COOK_SUMMARY_SECOND)
        assert.equal(ha.devices[DEVICE_ID].properties.cook_count, 872)
        thinq.emit('data', SAMPLE_COOK_ENERGY)
        assert.equal(ha.devices[DEVICE_ID].properties.cook_energy, 84)
    })

    test('publishes lifetime cooking hours, and each cook length from the next summary', () => {
        const { ha, thinq } = makeDevice()
        const p = () => ha.devices[DEVICE_ID].properties
        const components = (ha.devices[DEVICE_ID].config as { components: Record<string, unknown> }).components
        assert.ok(components.cook_seconds)
        assert.ok(components.cook_hours)
        thinq.emit('data', SAMPLE_COOK_SUMMARY) // 0x001c083b s
        assert.equal(p().cook_hours, 510.31)
        assert.equal(p().cook_seconds, undefined) // no earlier total to compare with
        thinq.emit('data', SAMPLE_COOK_SUMMARY_SECOND) // same total
        assert.equal(p().cook_seconds, undefined)
        thinq.emit('data', SAMPLE_NEXT_COOK_SUMMARY) // 0x001c08b3: a 2:00 cook
        assert.equal(p().cook_seconds, 120)
        assert.equal(p().cook_hours, 510.34)
        thinq.emit('data', SAMPLE_NEXT_COOK_SUMMARY_SECOND)
        assert.equal(p().cook_seconds, 120)
    })

    test('publishes the temperature report in °F', () => {
        const { ha, thinq } = makeDevice()
        assert.ok((ha.devices[DEVICE_ID].config as { components: Record<string, unknown> }).components.temperature)
        thinq.emit('data', SAMPLE_TEMPERATURE_IDLE)
        assert.equal(ha.devices[DEVICE_ID].properties.temperature, 65)
        thinq.emit('data', SAMPLE_TEMPERATURE_AFTER_COOKS)
        assert.equal(ha.devices[DEVICE_ID].properties.temperature, 85)
    })

    test('ignores an energy report whose two copies disagree', () => {
        const { ha, thinq } = makeDevice()
        thinq.emit('data', buf('AA0B413E005400550088BB'))
        assert.equal(ha.devices[DEVICE_ID].properties.cook_energy, undefined)
    })
})

// From the MHES1738F's capture, 2026-11-19: a 4:00 Kitchen Timer, set while the last cook still showed Done.
const TIMER_SET = buf(
    'AA0041B2000C2D0A01030000000100000000000000014300000000000000000000000000000000000000000000000000000000007CBB',
)
const TIMER_3_59_DONE = buf(
    'AA6241EC053000014000000000000000FF030D000000000000000000000000000000C3000000005314008080808001000000053000015500000000000000FF030D00000000000000033B000000000000C3000000005314008080808001000000B9BB',
)
const TIMER_3_33_IDLE = buf(
    'AA6241EC003000015500000000000000FF030D000000000000000323000000000000C3000000005314008080808001000000003000015500000000000000FF030D000000000000000321000000000000C300000000531400808080800100000056BB',
)
const TIMER_RANG_EVENT = buf(
    'AA0041B2000C2D0A0103000000030000000000000000000000000000000000000000000000000000000000000000000000000000B2BB',
)
const TIMER_0_00 = buf(
    'AA6241EC003000015500000000000000FF030D000000000000000001000000000000C3000000005314008080808001000000003000015500000000000000FF030D000000000000000000000000000000C3000000005314008080808001000000EFBB',
)
const TIMER_CLEARED_EVENT = buf(
    'AA0041B2000C2D0A01030000000000000000000000033C3C43000000000000000000000000000000000000000000000000000000F7BB',
)

describe(`${MODEL_ID} kitchen timer`, () => {
    test('publishes the countdown through Done and Idle, and an event when it rings', () => {
        const { ha, thinq } = makeDevice()
        const p = () => ha.devices[DEVICE_ID].properties
        const components = (ha.devices[DEVICE_ID].config as { components: Record<string, unknown> }).components
        assert.ok(components.timer_remaining)
        assert.ok(components.timer_finished)
        thinq.emit('data', TIMER_SET)
        assert.equal(p().timer_finished, undefined)
        thinq.emit('data', TIMER_3_59_DONE)
        assert.equal(p().timer_remaining, 239)
        assert.equal(p().status, 'Done')
        thinq.emit('data', TIMER_3_33_IDLE)
        assert.equal(p().timer_remaining, 213)
        assert.equal(p().status, 'Idle')
        thinq.emit('data', TIMER_RANG_EVENT)
        assert.equal(p().timer_finished, JSON.stringify({ event_type: 'finished' }))
        thinq.emit('data', TIMER_0_00)
        assert.equal(p().timer_remaining, 0)
    })

    test('a cleared timer is not a finish', () => {
        const { ha, thinq } = makeDevice()
        thinq.emit('data', TIMER_CLEARED_EVENT)
        assert.equal(ha.devices[DEVICE_ID].properties.timer_finished, undefined)
    })
})
