// Small pieces shared by the domain monitor, the dashboard and the admin area.

// Registry dates are calendar days, so they are shown in UTC to avoid slipping a day in some time zones.
export const formatDay = (day) =>
  day ? new Date(day + 'T00:00:00Z').toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }) : '-';

export function DaysBadge({ domain }) {
  const n = domain.daysLeft;
  if (n === null || n === undefined) return <span className="badge">No date</span>;
  if (n < 0) return <span className="badge badge-danger">Expired {Math.abs(n)} day{n === -1 ? '' : 's'} ago</span>;
  if (n === 0) return <span className="badge badge-danger">Expires today</span>;
  const cls = n <= 7 ? 'badge-danger' : n <= 30 ? 'badge-warning' : 'badge-success';
  return <span className={'badge ' + cls}>{n} day{n === 1 ? '' : 's'} left</span>;
}
