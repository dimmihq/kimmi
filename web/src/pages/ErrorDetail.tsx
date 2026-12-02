import { Play, SearchX } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  type ErrorDetail as ErrorData,
  type Occurrence,
  recordingsHref,
  type StackFrame,
  useErrorGroup,
} from '@/api/analytics';
import { isNotFound } from '@/api/app';
import { ago, clock, compact } from '@/lib/format';
import { useTrail } from '@/shell/AppFrame';
import { ErrorNote, Skeleton, SkeletonRows } from '@/shell/states';
import {
  cn,
  CodeBlock,
  EmptyState,
  Figure,
  LinkButton,
  Page,
  PageHeader,
  Panel,
  PanelHeader,
  Segmented,
  Tag,
} from '@/ui';
import { DaysPicker, useDays } from './analytics/window';

/** What the SDK sent with an error; anything unreadable counts as nothing. */
function errorProps(text: string): { source: string; stack: string } {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object') {
      const { source, stack } = value as { source?: unknown; stack?: unknown };
      return {
        source: typeof source === 'string' ? source : '',
        stack: typeof stack === 'string' ? stack : '',
      };
    }
  } catch {
    // Not JSON: there is no stack to show.
  }
  return { source: '', stack: '' };
}

/** One very long line, or bundle names that only a build step writes. */
function looksMinified(stack: string) {
  const lines = stack.split('\n');
  return (
    (lines.length === 1 && stack.length > 300) ||
    lines.some((line) => line.length > 500) ||
    /\.min\.|[.-][0-9a-f]{8,}\.(?:m?js|cjs)/i.test(stack)
  );
}

/** A stack as the code that was written: each frame's place in the source, with the lines around it. */
function Frames({ frames }: { frames: StackFrame[] }) {
  // The first frame kimmi could map is where the error was thrown: it starts open.
  const first = frames.findIndex((frame) => frame.mapped);
  const [open, setOpen] = useState<number>(first);
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-canvas">
      {frames.map((frame, index) => {
        const expanded = open === index && frame.mapped && (frame.code?.length ?? 0) > 0;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a stack is an ordered list
          <div key={index} className="border-b border-line-subtle last:border-b-0">
            <button
              type="button"
              disabled={!frame.mapped || !frame.code?.length}
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? -1 : index)}
              className={cn(
                'flex w-full items-baseline gap-3 px-3.5 py-2 text-left font-mono text-mono',
                frame.mapped ? 'text-fg-secondary hover:bg-hover' : 'text-fg-ghost',
              )}
            >
              <span className={cn('min-w-0 shrink truncate', frame.mapped && 'text-fg')}>
                {frame.function || '(anonymous)'}
              </span>
              <span className="min-w-0 flex-1 truncate text-right">
                {frame.mapped
                  ? `${frame.source}:${frame.sourceLine}:${frame.sourceColumn}`
                  : `${frame.file.replace(/^https?:\/\/[^/]+/, '')}:${frame.line}:${frame.column}`}
              </span>
            </button>
            {expanded ? (
              <pre className="overflow-x-auto border-t border-line-subtle bg-surface py-2 font-mono text-mono leading-[1.7]">
                {frame.code!.map((line) => (
                  <div
                    key={line.n}
                    className={cn('flex px-3.5', line.n === frame.sourceLine ? 'bg-danger-soft text-fg' : 'text-fg-muted')}
                  >
                    <span className="tabular w-10 shrink-0 select-none pr-3 text-right text-fg-ghost">{line.n}</span>
                    <span className="whitespace-pre">{line.text}</span>
                  </div>
                ))}
              </pre>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** The recording of an occurrence, opened five seconds before it. */
const watchHref = (projectId: string, entry: Occurrence) =>
  `/projects/${projectId}/recordings/${entry.visitId}?t=${Math.max(0, Math.floor((entry.ts - entry.startedAt) / 1000) - 5)}`;

export function ErrorDetail() {
  const { projectId = '', fingerprint = '' } = useParams();
  const [days, setDays] = useDays();
  const detail = useErrorGroup(projectId, fingerprint, days);
  const data = detail.data;
  useTrail(data ? data.group.message : null, true);

  const errorsHref = `/projects/${projectId}/errors${days === 7 ? '' : `?days=${days}`}`;
  const picker = <DaysPicker value={days} onChange={setDays} />;

  if (data) {
    return <ErrorView projectId={projectId} data={data} picker={picker} />;
  }
  if (detail.isPending) {
    return (
      <Page>
        <header className="mb-6">
          <Skeleton className="h-6 w-96 max-w-full" />
          <Skeleton className="mt-2.5 h-3 w-64" />
        </header>
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {['a', 'b', 'c', 'd'].map((key) => (
            <Panel key={key} className="flex min-h-[104px] flex-col px-4 py-3.5">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="mt-3 h-6 w-14" />
            </Panel>
          ))}
        </div>
        <Panel className="mt-3 overflow-hidden">
          <SkeletonRows count={5} />
        </Panel>
      </Page>
    );
  }
  if (isNotFound(detail.error)) {
    return (
      <Page>
        <PageHeader title="Error" actions={picker} />
        <EmptyState
          icon={SearchX}
          title="Error not found"
          description="It did not happen in this window, or the visits it happened in are no longer kept."
          action={<LinkButton to={errorsHref}>All errors</LinkButton>}
        />
      </Page>
    );
  }
  return (
    <Page>
      <Panel>
        <ErrorNote error={detail.error} onRetry={() => void detail.refetch()} />
      </Panel>
    </Page>
  );
}

function ErrorView({
  projectId,
  data,
  picker,
}: {
  projectId: string;
  data: ErrorData;
  picker: ReactNode;
}) {
  const { group, occurrences } = data;
  const latest = occurrences.reduce<Occurrence | null>(
    (best, entry) => (best && best.ts >= entry.ts ? best : entry),
    null,
  );
  const props = errorProps(latest?.props ?? '');
  const source = props.source || group.source;
  const frames = latest?.frames ?? [];
  const mapped = frames.some((frame) => frame.mapped);
  const [view, setView] = useState<'source' | 'raw'>('source');

  return (
    <Page>
      <PageHeader
        title={<span className="block break-words font-mono text-title">{group.message}</span>}
        description={
          <span className="font-mono text-mono">
            {[group.source, group.path].filter(Boolean).join(' · ')}
          </span>
        }
        actions={
          <>
            {picker}
            <LinkButton to={recordingsHref(projectId, { event: `error:${group.fingerprint}` })}>
              All recordings
            </LinkButton>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Figure label="Visits affected" value={compact(group.visits)} detail="In this window" />
        <Figure label="Occurrences" value={compact(group.count)} detail="In this window" />
        <Figure label="First seen" value={ago(group.firstSeen)} detail={clock(group.firstSeen)} />
        <Figure label="Last seen" value={ago(group.lastSeen)} detail={clock(group.lastSeen)} />
      </div>

      <Panel className="mt-3">
        <PanelHeader
          title="Stack"
          description={
            mapped ? (
              <span className="inline-flex items-center gap-2">
                From the latest occurrence <Tag tone="brand">Source maps applied</Tag>
              </span>
            ) : (
              'From the latest occurrence'
            )
          }
          action={
            mapped ? (
              <Segmented
                label="Stack view"
                value={view}
                onChange={setView}
                options={[
                  { value: 'source', label: 'Source' },
                  { value: 'raw', label: 'As shipped' },
                ]}
              />
            ) : null
          }
        />
        <div className="px-4 pb-4">
          {props.stack ? (
            <>
              {mapped && view === 'source' ? (
                <Frames frames={frames} />
              ) : (
                <CodeBlock code={props.stack} label={source} />
              )}
              {!mapped && looksMinified(props.stack) ? (
                <p className="mt-2 text-hint text-fg-meta">
                  This is the code as the browser ran it.{' '}
                  <Link
                    to={`/projects/${projectId}/settings/source-maps`}
                    className="text-fg-secondary underline underline-offset-2 hover:text-fg"
                  >
                    Upload source maps
                  </Link>{' '}
                  to read it as the code you wrote.
                </p>
              ) : null}
            </>
          ) : (
            <p className="py-6 text-center text-body text-fg-meta">
              The browser sent no stack with this error.
            </p>
          )}
        </div>
      </Panel>

      <Panel className="mt-3 overflow-hidden">
        <PanelHeader title="Occurrences" description="Latest first, with the recording when there is one" />
        <div className="flex h-[38px] items-center gap-4 border-y border-line-subtle px-4 text-label text-fg-meta">
          <span className="w-28 shrink-0">Time</span>
          <span className="min-w-0 flex-1">Page</span>
          <span className="hidden w-44 shrink-0 md:block">Browser</span>
          <span className="hidden w-28 shrink-0 lg:block">Release</span>
          <span className="w-24 shrink-0 text-right">Recording</span>
        </div>
        {occurrences.length === 0 ? (
          <p className="px-4 py-10 text-center text-body text-fg-meta">
            No occurrence of this error is kept in this window.
          </p>
        ) : (
          occurrences.map((entry) => (
            <div
              key={`${entry.visitId}:${entry.ts}`}
              className="flex h-12 items-center gap-4 border-b border-line-subtle px-4 last:border-b-0"
            >
              <span className="tabular w-28 shrink-0 text-control text-fg">{clock(entry.ts)}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-mono text-fg-muted">
                {entry.path}
              </span>
              <span className="hidden w-44 shrink-0 truncate text-control text-fg-muted md:block">
                {[entry.browser, entry.os].filter(Boolean).join(' · ')}
              </span>
              <span className="hidden w-28 shrink-0 truncate font-mono text-mono text-fg-muted lg:block">
                {entry.release || <span className="text-fg-ghost">None</span>}
              </span>
              <span className="flex w-24 shrink-0 justify-end">
                {entry.recorded ? (
                  <LinkButton size="sm" icon={Play} to={watchHref(projectId, entry)}>
                    Watch
                  </LinkButton>
                ) : (
                  <span className="text-hint text-fg-ghost">Not recorded</span>
                )}
              </span>
            </div>
          ))
        )}
      </Panel>
    </Page>
  );
}
