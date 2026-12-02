import { Play, SearchX } from 'lucide-react';
import { useParams, useSearchParams } from 'react-router-dom';
import { recordingsHref } from '@/api/analytics';
import { type EventDay, useEventDetail } from '@/api/product';
import { compact, shortDay } from '@/lib/format';
import { useTrail } from '@/shell/AppFrame';
import { ErrorNote, Skeleton } from '@/shell/states';
import {
  EmptyState,
  Figure,
  LinkButton,
  Page,
  PageHeader,
  Panel,
  PanelHeader,
  Select,
  Tooltip,
} from '@/ui';
import { FigureSkeleton, Quiet, RankRow, RankSkeleton } from './analytics/parts';
import { DaysPicker, useDays } from './analytics/window';

const amount = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });

/** What the SDK tracks by itself, as the analytics page names it. */
const AUTOMATIC: Record<string, string> = {
  $outbound: 'Outbound link',
  $download: 'Download',
  $email: 'Email link',
  $phone: 'Phone link',
  $form: 'Form submit',
  $flag: 'Flag seen',
};

function DayChart({ days }: { days: EventDay[] }) {
  const max = Math.max(1, ...days.map((entry) => entry.count));
  return (
    <div className="px-4 pb-4">
      <div className="relative h-44">
        {[0, 0.5, 1].map((tick) => (
          <span
            key={tick}
            className="absolute inset-x-0 border-t border-dashed border-line-subtle"
            style={{ top: `${tick * 100}%` }}
          />
        ))}
        <div className="absolute inset-0 flex items-end gap-[3px]">
          {days.map((entry) => (
            <Tooltip
              key={entry.date}
              label={
                <span className="block text-left">
                  <span className="block font-semibold">{shortDay(entry.date)}</span>
                  <span className="tabular block opacity-80">
                    {compact(entry.count)} times · {compact(entry.visits)} visits
                    {entry.value !== 0 ? ` · ${amount(entry.value)} value` : ''}
                  </span>
                </span>
              }
            >
              <div
                className="max-w-40 flex-1 rounded-t-[2px] bg-brand transition-opacity hover:opacity-80"
                style={{ height: `${(entry.count / max) * 100}%`, minHeight: entry.count ? 2 : 0 }}
              />
            </Tooltip>
          ))}
        </div>
      </div>
      <div className="mt-2 flex justify-between font-mono text-[0.65rem] text-fg-ghost">
        <span>{days[0] ? shortDay(days[0].date) : null}</span>
        {days.length > 1 ? <span>{shortDay(days[days.length - 1]!.date)}</span> : null}
      </div>
    </div>
  );
}

export function EventDetail() {
  const { projectId = '', name: raw = '' } = useParams();
  const name = decodeURIComponent(raw);
  const [days, setDays] = useDays();
  const [params, setParams] = useSearchParams();
  const prop = params.get('by') ?? '';
  const detail = useEventDetail(projectId, name, prop, days);
  const data = detail.data;
  const label = AUTOMATIC[name] ?? name;
  useTrail(label, true);

  const setProp = (next: string) =>
    setParams(
      (current) => {
        const out = new URLSearchParams(current);
        if (next) out.set('by', next);
        else out.delete('by');
        return out;
      },
      { replace: true },
    );

  const header = (
    <PageHeader
      title={<span className={AUTOMATIC[name] ? undefined : 'font-mono text-title'}>{label}</span>}
      description="How often this event fires, and what it carries"
      actions={
        <>
          <DaysPicker value={days} onChange={setDays} />
          <LinkButton icon={Play} to={recordingsHref(projectId, { event: `track:${name}` })}>
            Recordings
          </LinkButton>
        </>
      }
    />
  );

  if (detail.isError && !data) {
    return (
      <Page>
        {header}
        <Panel>
          <ErrorNote error={detail.error} onRetry={() => void detail.refetch()} />
        </Panel>
      </Page>
    );
  }
  if (!data) {
    return (
      <Page>
        {header}
        <div className="grid gap-3 sm:grid-cols-3">
          <FigureSkeleton />
          <FigureSkeleton />
          <FigureSkeleton />
        </div>
        <Panel className="mt-3">
          <PanelHeader title="Per day" />
          <div className="px-4 pb-4">
            <Skeleton className="h-44 w-full" />
          </div>
        </Panel>
        <Panel className="mt-3 pb-2">
          <PanelHeader title="Properties" />
          <RankSkeleton rows={5} />
        </Panel>
      </Page>
    );
  }
  if (data.count === 0) {
    return (
      <Page>
        {header}
        <EmptyState
          icon={SearchX}
          title="Not fired in this window"
          description="Pick a longer window, or check the event's name."
          action={<LinkButton to={`/projects/${projectId}/analytics`}>Analytics</LinkButton>}
        />
      </Page>
    );
  }

  const top = Math.max(1, ...data.values.map((entry) => entry.count));
  const picked = data.prop || '';
  return (
    <Page>
      {header}
      <div className="grid gap-3 sm:grid-cols-3">
        <Figure label="Times fired" value={compact(data.count)} detail={data.truncated ? 'Of the latest 200,000' : 'In this window'} />
        <Figure label="Visits" value={compact(data.visits)} detail="Visits it happened in" />
        <Figure
          label="Value"
          value={data.value !== 0 ? amount(data.value) : '0'}
          detail="Sum of value or revenue"
        />
      </div>

      <Panel className="mt-3">
        <PanelHeader title="Per day" description="Times fired each day" />
        <DayChart days={data.days} />
      </Panel>

      <Panel className="mt-3 pb-2">
        <PanelHeader
          title="Properties"
          description={
            data.props.length === 0
              ? 'What the event was sent with'
              : picked
                ? `Split by ${picked}`
                : 'Pick a property to split the event by'
          }
          action={
            data.props.length > 0 ? (
              <Select
                label="Property"
                className="w-44"
                value={picked}
                onChange={setProp}
                options={[{ value: '', label: 'Choose a property' }, ...data.props.map((key) => ({ value: key, label: key }))]}
              />
            ) : null
          }
        />
        {data.props.length === 0 ? (
          <Quiet>
            This event carries no properties. Send some with{' '}
            <span className="font-mono text-mono">kimmi.track('{name}', {'{ plan: "pro" }'})</span>.
          </Quiet>
        ) : !picked ? (
          <div className="flex flex-wrap gap-1.5 px-4 pb-3">
            {data.props.map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setProp(key)}
                className="h-6 rounded-md bg-chip px-2 font-mono text-mono text-fg-muted transition-colors hover:bg-active hover:text-fg"
              >
                {key}
              </button>
            ))}
          </div>
        ) : (
          data.values.map((entry) => (
            <RankRow
              key={entry.value}
              mono
              share={entry.count / top}
              row={{
                name: entry.value,
                label: entry.value,
                count: entry.count,
                detail: `${compact(entry.visits)} ${entry.visits === 1 ? 'visit' : 'visits'}${entry.sum !== 0 ? ` · ${amount(entry.sum)} value` : ''}`,
              }}
            />
          ))
        )}
      </Panel>
    </Page>
  );
}
