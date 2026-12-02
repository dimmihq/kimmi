import { FileCode2, MoreHorizontal, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { type SourceMap, useDeleteSourceMaps, useSourceMaps } from '@/api/product';
import { useMe } from '@/api/queries';
import { canManage } from '@/api/settings';
import { ago, bytes } from '@/lib/format';
import {
  CodeBlock,
  ConfirmDialog,
  IconButton,
  Menu,
  Page,
  SettingSection,
  SettingsEmpty,
  SettingsHeader,
  SettingsListItem,
  toast,
} from '@/ui';
import { failed, InlineError, SkeletonItems } from '../settings/parts';

interface Release {
  release: string;
  maps: SourceMap[];
  bytes: number;
  latest: number;
}

function byRelease(maps: SourceMap[]): Release[] {
  const out = new Map<string, Release>();
  for (const map of maps) {
    const entry = out.get(map.release) ?? { release: map.release, maps: [], bytes: 0, latest: 0 };
    entry.maps.push(map);
    entry.bytes += map.sizeBytes;
    entry.latest = Math.max(entry.latest, map.createdAt);
    out.set(map.release, entry);
  }
  return [...out.values()].sort((a, b) => b.latest - a.latest);
}

export function SourceMaps() {
  const { projectId = '' } = useParams();
  const isAdmin = canManage(useMe().data?.user.role);
  const maps = useSourceMaps(projectId);
  const remove = useDeleteSourceMaps(projectId);
  const [deleting, setDeleting] = useState<Release | null>(null);
  const host = window.location.origin;

  const cli = `KIMMI_HOST=${host} \\
KIMMI_TOKEN=km_sec_... \\
KIMMI_PROJECT=${projectId} \\
npx -p @dimmi/kimmi-node kimmi-sourcemaps upload ./dist --release v1.4.0`;
  const curl = `curl -X POST "${host}/api/v1/projects/${projectId}/sourcemaps?release=v1.4.0&name=assets/app-4f2a.js" \\
  -H "Authorization: Bearer km_sec_..." \\
  --data-binary @dist/assets/app-4f2a.js.map`;

  return (
    <Page>
      <SettingsHeader
        title="Source maps"
        description="Upload the source maps of a build and error stacks read as the code you wrote, not as the bundle the browser ran. Maps stay on this server and are never sent to a browser."
      />

      <SettingSection
        title="Upload"
        description="Run this after each build, with a write token from API tokens. Pass the same release to kimmi.init({ release }) so each error finds the maps of its own build."
      >
        <div className="flex flex-col gap-3 p-5">
          <CodeBlock code={cli} label="With the CLI" />
          <CodeBlock code={curl} label="Or one file with curl" />
          <p className="text-hint text-fg-meta">
            A map is matched to a stack frame by the end of the file's path, so{' '}
            <span className="font-mono text-mono">assets/app-4f2a.js</span> covers{' '}
            <span className="font-mono text-mono">https://your.site/assets/app-4f2a.js</span>.
          </p>
        </div>
      </SettingSection>

      <SettingSection title="Uploaded" description="By release, newest first">
        {maps.isPending ? (
          <SkeletonItems count={2} />
        ) : maps.isError ? (
          <InlineError error={maps.error} onRetry={() => void maps.refetch()} />
        ) : maps.data.length === 0 ? (
          <SettingsEmpty
            icon={FileCode2}
            title="No source maps yet"
            description="Until a build's maps are uploaded, stacks show the minified code."
          />
        ) : (
          byRelease(maps.data).map((entry) => (
            <SettingsListItem
              key={entry.release}
              leading={
                <span className="flex size-7 items-center justify-center rounded-md bg-chip text-fg-muted">
                  <FileCode2 className="size-3.5" />
                </span>
              }
              title={
                entry.release ? (
                  <span className="truncate font-mono text-mono">{entry.release}</span>
                ) : (
                  <span className="truncate">No release</span>
                )
              }
              description={`${entry.maps.length} ${entry.maps.length === 1 ? 'file' : 'files'} · ${bytes(entry.bytes)} · uploaded ${ago(entry.latest)}`}
              meta={
                <span className="max-w-64 truncate font-mono text-mono">
                  {entry.maps
                    .slice(0, 2)
                    .map((map) => map.name.split('/').pop())
                    .join(', ')}
                  {entry.maps.length > 2 ? ` +${entry.maps.length - 2}` : ''}
                </span>
              }
              actions={
                isAdmin ? (
                  <Menu
                    align="end"
                    trigger={<IconButton icon={MoreHorizontal} label="Release actions" />}
                    actions={[
                      {
                        id: 'delete',
                        label: 'Delete maps',
                        icon: Trash2,
                        tone: 'danger',
                        onSelect: () => setDeleting(entry),
                      },
                    ]}
                  />
                ) : null
              }
            />
          ))
        )}
      </SettingSection>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title="Delete these source maps?"
        description={`Errors of ${deleting?.release || 'builds without a release'} go back to showing minified stacks. You can upload the maps again.`}
        confirmLabel="Delete"
        danger
        onConfirm={() => {
          if (!deleting) return;
          remove.mutate(deleting.release, {
            onSuccess: () => toast('Source maps deleted'),
            onError: failed,
          });
        }}
      />
    </Page>
  );
}
