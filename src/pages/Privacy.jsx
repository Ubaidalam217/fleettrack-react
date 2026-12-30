import { useEffect } from 'react'

/**
 * Public privacy policy — /privacy (no sign-in). Google Play asks for a public address
 * for it when the mobile app is listed, and the website links to the same text.
 * Plain words on purpose; it describes what the app really does.
 */

const UPDATED = '30 December 2026'
const CONTACT = 'support@ltfms.com'

const SECTIONS = [
  {
    title: 'Who we are',
    body: [
      'FleetmaxX is a fleet tracking service run by Location Tracker GPS Systems Trading ("we", "us"). It has a website and a mobile app. A company that uses FleetmaxX (the "customer") gives its staff accounts to see its own vehicles.',
    ],
  },
  {
    title: 'What the service collects',
    list: [
      'Account details: your name, e-mail address and role, and the screens you may open. Your password is stored only as a one-way hash.',
      'Vehicle data sent by the trackers fitted in your customer\'s vehicles: position, speed, heading, ignition, odometer, fuel level, temperature and similar readings, with the time of each reading.',
      'Information your customer enters: vehicle numbers, driver names, mobile numbers, licence and document dates, geofences, journeys and alert rules.',
      'Alerts and notifications raised for your account, and a device token so the mobile app can receive them.',
      'An optional profile picture, only if you choose one (the app asks for access to your camera or photos at that moment).',
      'Basic technical logs (time of sign-in, errors) used to keep the service safe and working.',
    ],
  },
  {
    title: 'What the mobile app does not collect',
    body: [
      'The app does not read the location of your phone. The positions you see on the map are those of the vehicles\' trackers.',
      'The app shows no advertising and has no third-party advertising or analytics tools.',
    ],
  },
  {
    title: 'How we use it',
    list: [
      'To show your vehicles, trips, reports and alerts to the people your customer has allowed to see them.',
      'To send alert notifications (for example over-speed, geofence or document-expiry alerts).',
      'To keep the service secure, fix faults and meet legal obligations.',
    ],
  },
  {
    title: 'Who can see your data',
    body: [
      'Data is visible only inside your customer\'s account, to the users it has authorised. We do not sell personal data.',
      'We use service providers to run FleetmaxX: cloud hosting, tracking-data and map services, and push-notification delivery. They process data for us under our instructions and only to provide the service.',
      'We may disclose data if the law or a competent authority requires it.',
    ],
  },
  {
    title: 'How long we keep it',
    body: [
      'Vehicle history is kept for the period set for the service (about 90 days of detailed readings, longer for daily totals and reports) and then removed. Account data is kept while the account is active, and deleted or anonymised on request unless we must keep it by law.',
    ],
  },
  {
    title: 'Security',
    body: [
      'Connections to the website, the app and the server use HTTPS. Access is limited by role, and every account sees only the vehicles it is allowed to see. No system is perfectly secure, so please keep your password private and tell us at once if you think your account has been misused.',
    ],
  },
  {
    title: 'Your choices and rights',
    list: [
      'Ask your company administrator to correct or remove your account, or write to us and we will pass the request on.',
      'Switch alert notifications off in your phone\'s settings at any time.',
      'Ask us what data we hold about you, or to delete it, at the address below.',
    ],
  },
  {
    title: 'Children',
    body: ['FleetmaxX is a business service and is not meant for children.'],
  },
  {
    title: 'Changes to this policy',
    body: ['If we change this policy we will update the date at the top. Material changes will also be shown in the app or on the website.'],
  },
]

export default function Privacy() {
  useEffect(() => {
    const previous = document.title
    document.title = 'Privacy Policy | FleetmaxX'
    return () => { document.title = previous }
  }, [])

  return (
    <main style={{ minHeight: '100vh', background: '#f1f6f9', color: '#0b2530', fontFamily: 'Inter, system-ui, -apple-system, Segoe UI, sans-serif', padding: '32px 16px 64px' }}>
      <div style={{ maxWidth: 760, margin: '0 auto', background: '#ffffff', borderRadius: 18, boxShadow: '0 6px 30px rgba(8,50,70,0.08)', padding: 'clamp(20px, 4vw, 40px)' }}>
        <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: '0.06em', color: '#0a8fb0' }}>FLEETMAXX</div>
        <h1 style={{ fontSize: 'clamp(26px, 5vw, 34px)', margin: '6px 0 4px', lineHeight: 1.15 }}>Privacy Policy</h1>
        <p style={{ margin: '0 0 24px', color: '#5b7280', fontSize: 14 }}>Last updated: {UPDATED}</p>

        {SECTIONS.map(s => (
          <section key={s.title} style={{ marginBottom: 22 }}>
            <h2 style={{ fontSize: 19, margin: '0 0 8px' }}>{s.title}</h2>
            {s.body?.map(p => <p key={p} style={{ margin: '0 0 10px', lineHeight: 1.65, fontSize: 15.5 }}>{p}</p>)}
            {s.list && (
              <ul style={{ margin: '0 0 6px', paddingLeft: 22, lineHeight: 1.65, fontSize: 15.5 }}>
                {s.list.map(i => <li key={i} style={{ marginBottom: 6 }}>{i}</li>)}
              </ul>
            )}
          </section>
        ))}

        <section style={{ marginTop: 28, paddingTop: 18, borderTop: '1px solid #dbe6ec' }}>
          <h2 style={{ fontSize: 19, margin: '0 0 8px' }}>Contact</h2>
          <p style={{ margin: 0, lineHeight: 1.65, fontSize: 15.5 }}>
            Location Tracker GPS Systems Trading<br />
            E-mail: <a href={`mailto:${CONTACT}`} style={{ color: '#0a8fb0' }}>{CONTACT}</a>
          </p>
        </section>
      </div>
    </main>
  )
}
