import { Link, useLocation } from 'react-router-dom'
import { MessageCircle } from 'lucide-react'
import { TICKETS_PATH } from '../../data/tickets'

/**
 * The sidebar's Support entry (client, 2026-12-24): opens the ticket list.
 * A link, so it takes the sidebar's own item style (.ft-sb-item, 13px) with no
 * font of its own to keep in line.
 */
export default function SupportNavItem() {
  const { pathname } = useLocation()
  const active = pathname === TICKETS_PATH || pathname.startsWith(`${TICKETS_PATH}/`)
  return (
    <Link
      to={TICKETS_PATH}
      className="ft-sb-item"
      data-active={active ? 'true' : 'false'}
      aria-current={active ? 'page' : undefined}
    >
      <MessageCircle size={16} strokeWidth={1.9} style={{ flexShrink: 0 }} />
      <span>Support</span>
    </Link>
  )
}
