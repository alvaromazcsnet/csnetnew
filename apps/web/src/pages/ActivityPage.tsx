import { api, type ActivityEvent } from '../api';
import { useLoad } from '../components/useLoad';

const actions: Record<string, string> = {
  'config.create_list': 'Created list',
  'config.update_list': 'Updated list',
  'config.add_list_item': 'Added item',
  'config.update_list_item': 'Updated item',
  'config.create_activity_type': 'Created activity type',
  'config.update_activity_type': 'Updated activity type',
  'config.create_instrument': 'Created measure',
  'config.update_instrument': 'Changed measure draft',
  'config.publish_instrument': 'Published measure',
  'config.set_instrument_active': 'Switched measure on or off',
};

/** Every change to this organisation's configuration, by people in the web app and through AI assistants. */
export function ActivityPage({ org }: { org: string }) {
  const { data, error } = useLoad(() => api.activity(org), org);
  if (error) return <p className="alert">{error}</p>;
  if (!data) return null;
  if (data.events.length === 0) return <p className="empty">No changes have been made to this organisation yet.</p>;

  return (
    <section className="panel" aria-labelledby="activity-title">
      <div className="panel-head">
        <div>
          <h2 id="activity-title">Changes made</h2>
          <p className="small muted">Every change to this organisation's setup, newest first. This record can't be edited.</p>
        </div>
      </div>
      <ol className="timeline">
        {data.events.map((event) => (
          <Event key={event.id} event={event} />
        ))}
      </ol>
    </section>
  );
}

function Event({ event }: { event: ActivityEvent }) {
  const viaWebApp = event.via === 'CSnet 2.0 web app';
  const changed = describe(event);
  return (
    <li>
      <time dateTime={event.at}>
        {new Date(event.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
        <br />
        {new Date(event.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
      </time>
      <div style={{ display: 'grid', gap: 4 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
          <b>{actions[event.action] ?? event.action}</b>
          <span className="key">{event.target}</span>
        </div>
        {changed && <p className="small">{changed}</p>}
        <p className="small muted">
          {event.who ?? 'Unknown'}{' '}
          {viaWebApp ? 'in the web app' : <span className="tag tag-ai">via {event.via}</span>}
        </p>
      </div>
    </li>
  );
}

function describe(event: ActivityEvent): string | null {
  const before = event.before ?? {};
  const after = event.after ?? {};
  if (event.targetType === 'instrument') {
    const a = after as { name?: string; version?: number; summary?: string[]; active?: boolean };
    if (event.action === 'config.publish_instrument') return `Version ${a.version}${a.summary?.length ? `: ${a.summary.join('; ')}` : ''}`;
    if (event.action === 'config.create_instrument') return a.name ? `“${a.name}”` : null;
    if (event.action === 'config.set_instrument_active') return a.active ? 'switched on' : 'switched off';
    return null;
  }
  if (event.action.startsWith('config.create') || event.action === 'config.add_list_item') {
    const label = (after.label ?? after.name) as string | undefined;
    return label ? `“${label}”` : null;
  }
  const parts = Object.keys(after)
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => {
      if (k === 'active') return after[k] ? 'switched on' : 'switched off';
      return `${k === 'sortOrder' ? 'order' : k}: “${String(before[k] ?? '')}” to “${String(after[k] ?? '')}”`;
    });
  return parts.length ? parts.join('; ') : null;
}
