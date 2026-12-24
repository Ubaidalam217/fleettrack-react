import { impactLabel, impactTone, statusLabel, statusTone } from '../../data/tickets'

/** A small coloured label; the tone is one of blue, violet, amber, green, red, grey. */
export function Pill({ tone = 'grey', children }) {
  return <span className="tk-pill" data-tone={tone}>{children}</span>
}

export const StatusPill = ({ status }) => <Pill tone={statusTone(status)}>{statusLabel(status)}</Pill>

export const ImpactPill = ({ impact }) => <Pill tone={impactTone(impact)}>{impactLabel(impact)}</Pill>
