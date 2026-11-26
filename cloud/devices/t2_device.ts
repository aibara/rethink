import HADevice from './base'
import { Device as Thinq2Device } from '../thinq2/device'
import { type Connection } from '../homeassistant'
import { T2Multiplexer, Stream } from '../thinq2/multiplexer'
import { customPayload, fromRxPacket, txPacket, type ClipRxMessage } from '../thinq2/clip'

// Every device_packet carries the appliance's Wi-Fi RSSI. -100 is the modules' "no reading" value (seen on a
// WM5500HVA as it powered down). A device that lists this component under `rssi` gets it published, at most
// every SIGNAL_INTERVAL_MS unless it moved by SIGNAL_STEP dB: a dryer heartbeats every 1.5 s.
export const SIGNAL_COMPONENT = {
    platform: 'sensor',
    unique_id: '$deviceid-rssi',
    state_topic: '$this/rssi',
    name: 'Wi-Fi signal',
    device_class: 'signal_strength',
    unit_of_measurement: 'dBm',
    state_class: 'measurement',
    entity_category: 'diagnostic',
} as const
const SIGNAL_NONE = -100
const SIGNAL_STEP = 3
const SIGNAL_INTERVAL_MS = 10 * 60 * 1000

export default class T2Device extends HADevice {
    readonly stream: Stream
    constructor(
        HA: Connection,
        readonly thinq: Thinq2Device,
        mux?: T2Multiplexer,
    ) {
        super(HA, thinq.id, thinq.meta.modelId)
        if (mux) this.thinq.setMux(mux)
        this.stream = this.thinq.openStream()
        this.stream.on('packet', (packet) => {
            this.takeInSignal((packet as ClipRxMessage).rssi)
            const buf = fromRxPacket(packet)
            if (buf) this.onData(buf)
        })
    }

    private lastSignal?: { rssi: number; at: number }

    private takeInSignal(rssi: number | undefined) {
        if (!this.config?.components.rssi) return
        if (typeof rssi !== 'number' || rssi <= SIGNAL_NONE || rssi >= 0) return
        const now = Date.now()
        const last = this.lastSignal
        if (last && Math.abs(rssi - last.rssi) < SIGNAL_STEP && now - last.at < SIGNAL_INTERVAL_MS) return
        this.lastSignal = { rssi, at: now }
        this.publishProperty('rssi', rssi)
    }

    onData(buf: Buffer) {
        throw new Error('To be overriden')
    }

    send_packet(data: Buffer) {
        this.stream.send(txPacket(data))
    }

    send_custom(cmd: string, type: number, data: unknown) {
        this.stream.send(customPayload(cmd, type, data))
    }

    drop() {
        this.stream.destroy()
        super.drop()
    }
}
