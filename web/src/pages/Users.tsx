import { UserPlus } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { type ProductUser, useUsers } from '@/api/product';
import { ago, change, clock, compact, flag, shortDay, signed } from '@/lib/format';
import { ErrorNote, SkeletonRows } from '@/shell/states';
import { cn, EmptyState, Figure, Page, PageHeader, Panel, PanelHeader, Tooltip } from '@/ui';
import { FigureSkeleton, Quiet, RankRow } from './analytics/parts';
import { DaysPicker, useDays } from './analytics/window';

const userLabel = (user: ProductUser) => user.name || user.email || user.accounts[0] || user.id;

const sourceOf = (user: ProductUser) => user.origin?.source ?? 'Unknown';

function SignupsChart({ days }: { days: { date: string; signups: number }[] }) {
  const max = Math.max(1, ...days.map((day) => day.signups));
  return (
    <div className="px-4 pb-4">
      <div className="flex h-40 items-end gap-[3px] border-b border-line-subtle">
        {days.map((day) => (
          <Tooltip key={day.date} label={`${shortDay(day.date)}: ${day.signups}`}>
            <div className="flex h-full max-w-40 flex-1 items-end">
              <div
                className="w-full rounded-t-[2px] bg-brand"
                style={{ height: `${(day.signups / max) * 100}%` }}
              />
            </div>
          </Tooltip>
        ))}
      </div>
      <div className="mt-2 flex justify-between font-mono text-[0.65rem] text-fg-ghost">
        <span>{days[0] ? shortDay(days[0].date) : ''}</span>
        <span>{days.length > 1 ? shortDay(days[days.length - 1].date) : ''}</span>
      </div>
    </div>
  );
}

function Ranked({
  title,
  rows,
  empty,
  mono,
  picked,
  onPick,
}: {
  title: string;
  rows: { name: string; count: number }[];
  empty: string;
  mono?: boolean;
  picked?: string;
  onPick?: (name: string) => void;
}) {
  const max = Math.max(1, ...rows.map((row) => row.count));
  return (
    <Panel>
      <PanelHeader title={title} />
      <div className="pb-2">
        {rows.length === 0 ? (
          <Quiet>{empty}</Quiet>
        ) : (
          rows.map((row) => (
            <RankRow
              key={row.name}
              row={{ name: row.name, label: row.name, count: row.count }}
              share={row.count / max}
              mono={mono}
              active={picked === row.name}
              onPick={onPick ? () => onPick(row.name) : undefined}
            />
          ))
        )}
      </div>
    </Panel>
  );
}

function Cell({ className, children }: { className?: string; children: ReactNode }) {
  return <span className={cn('truncate text-control text-fg-muted', className)}>{children}</span>;
}

function UserRow({ user, projectId }: { user: ProductUser; projectId: string }) {
  const navigate = useNavigate();
  const label = userLabel(user);
  const under = [...user.accounts.filter((account) => account !== label), user.origin?.landing]
    .filter(Boolean)
    .join(' · ');
  const body = (
    <>
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-control text-fg">
          {user.countryCode ? <span className="mr-1.5">{flag(user.countryCode)}</span> : null}
          {label}
        </span>
        {under ? <span className="block truncate text-hint text-fg-meta">{under}</span> : null}
      </span>
      <Cell className="w-36 text-left">
        {sourceOf(user)}
        {user.origin?.campaign ? (
          <span className="block truncate text-hint text-fg-meta">{user.origin.campaign}</span>
        ) : null}
      </Cell>
      <Cell className="tabular hidden w-32 text-right sm:block">
        {user.exact ? clock(user.signedUpAt) : `before ${clock(user.signedUpAt)}`}
      </Cell>
      <Cell className="hidden w-52 text-left lg:block">
        {user.actions === 0 ? (
          <span className="text-fg-ghost">Nothing yet</span>
        ) : (
          user.topActions.map((action) => `${action.name} ${action.count}`).join(', ')
        )}
      </Cell>
      <Cell className="tabular hidden w-14 text-right md:block">{user.visits}</Cell>
      <Cell className="tabular w-20 text-right">{ago(user.lastSeen)}</Cell>
    </>
  );
  const row = 'flex min-h-12 w-full items-center gap-4 border-b border-line-subtle px-4 py-1.5 last:border-b-0';
  return user.visitorId ? (
    <button
      type="button"
      onClick={() => navigate(`/projects/${projectId}/visitors/${user.visitorId}`)}
      className={cn(row, 'hover:bg-hover')}
    >
      {body}
    </button>
  ) : (
    <div className={row}>{body}</div>
  );
}

/** Who signed up, where they came from and what they did after. */
export function Users() {
  const { projectId = '' } = useParams();
  const [days, setDays] = useDays();
  const [source, setSource] = useState('');
  const report = useUsers(projectId, days);
  const data = report.data;
  const delta = data ? change(data.signups, data.previous) : null;
  const shown = useMemo(
    () => (data?.items ?? []).filter((user) => !source || sourceOf(user) === source),
    [data, source],
  );

  return (
    <Page>
      <PageHeader
        title="Users"
        description="Who signed up, where they came from and what they did after"
        actions={<DaysPicker value={days} onChange={setDays} />}
      />

      {report.isPending ? (
        <>
          <div className="mb-3 grid grid-cols-2 gap-3 xl:grid-cols-4">
            <FigureSkeleton />
            <FigureSkeleton />
            <FigureSkeleton />
            <FigureSkeleton />
          </div>
          <Panel className="overflow-hidden">
            <SkeletonRows count={8} />
          </Panel>
        </>
      ) : !data ? (
        <Panel>
          <ErrorNote error={report.error} onRetry={() => void report.refetch()} />
        </Panel>
      ) : data.total === 0 ? (
        <Panel>
          <EmptyState
            icon={UserPlus}
            title="No users yet"
            description={
              <>
                Call <code className="font-mono text-mono">kimmi.identify(id)</code> once someone
                signs in, or send your list of users from your backend.
              </>
            }
          />
        </Panel>
      ) : (
        <>
          <div className="mb-3 grid grid-cols-2 gap-3 xl:grid-cols-4">
            <Figure label="Users" value={compact(data.total)} detail="Everyone, whenever they signed up" />
            <Figure
              label="Sign-ups"
              value={compact(data.signups)}
              detail={`${compact(data.previous)} in the ${days} days before`}
              delta={delta === null ? undefined : signed(delta)}
              deltaTone={data.signups >= data.previous ? 'good' : 'bad'}
            />
            <Figure label="Active users" value={compact(data.active)} detail={`Seen in the last ${days} days`} />
            <Figure
              label="Only signed up"
              value={compact(data.idle)}
              detail="New users with no tracked action since"
            />
          </div>

          <Panel className="mb-3">
            <PanelHeader title="Sign-ups per day" />
            <SignupsChart days={data.days} />
          </Panel>

          <div className="mb-3 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <Ranked
              title="Sources"
              rows={data.sources}
              empty="No sign-ups in this window"
              picked={source}
              onPick={(name) => setSource(name === source ? '' : name)}
            />
            <Ranked title="Campaigns" rows={data.campaigns} empty="No tagged links in this window" />
            <Ranked title="First pages" rows={data.landings} empty="No first pages recorded" mono />
            <Ranked title="Countries" rows={data.countries} empty="No countries recorded" />
          </div>

          <Panel className="overflow-hidden">
            <PanelHeader
              title={source ? `Users from ${source}` : 'All users'}
              description="Latest sign-up first. Unknown means kimmi first saw them after they signed up."
            />
            <div className="flex h-[38px] items-center gap-4 border-y border-line-subtle px-4 text-label text-fg-meta">
              <span className="min-w-0 flex-1">User</span>
              <span className="w-36">Came from</span>
              <span className="hidden w-32 text-right sm:block">Signed up</span>
              <span className="hidden w-52 lg:block">What they did</span>
              <span className="hidden w-14 text-right md:block">Visits</span>
              <span className="w-20 text-right">Last seen</span>
            </div>
            {shown.map((user) => (
              <UserRow key={user.id} user={user} projectId={projectId} />
            ))}
            {shown.length === 0 ? <Quiet>No users from {source}</Quiet> : null}
          </Panel>
          {data.total > data.items.length ? (
            <p className="mt-3 text-meta text-fg-meta">
              The list shows the latest {compact(data.items.length)} of {compact(data.total)} users.
            </p>
          ) : null}
        </>
      )}
    </Page>
  );
}
