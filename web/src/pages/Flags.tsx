import { Flag as FlagIcon, MoreHorizontal, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/http';
import { useMe } from '@/api/queries';
import { canManage, useProjectSettings, useUpdateProjectSettings } from '@/api/settings';
import type { ConditionOp, Flag } from '@/api/types';
import { ErrorNote, SkeletonRows } from '@/shell/states';
import {
  Button,
  CodeBlock,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Field,
  IconButton,
  Input,
  Menu,
  type Option,
  Page,
  PageHeader,
  Panel,
  Select,
  Switch,
  Tag,
  toast,
} from '@/ui';

const OPS: Option<ConditionOp>[] = [
  { value: 'is', label: 'is' },
  { value: 'is_not', label: 'is not' },
  { value: 'contains', label: 'contains' },
  { value: 'starts_with', label: 'starts with' },
  { value: 'ends_with', label: 'ends with' },
];

const OP_LABEL = Object.fromEntries(OPS.map((op) => [op.value, op.label])) as Record<ConditionOp, string>;

const blank = (): Flag => ({ key: '', description: '', enabled: true, rollout: 100, conditions: [], variants: [] });

/** The first thing the server found wrong, in words. */
function problem(error: unknown) {
  if (error instanceof ApiError) {
    const first = Object.values(error.fields)[0];
    if (first) return first;
  }
  return errorMessage(error);
}

/** Who gets a flag, in one line. */
function audience(flag: Flag) {
  const who =
    flag.conditions.length === 0
      ? 'everyone'
      : `visitors whose ${flag.conditions.map((c) => `${c.prop} ${OP_LABEL[c.op]} ${c.value}`).join(' and ')}`;
  const share = flag.rollout === 100 ? 'All of' : flag.rollout === 0 ? 'None of' : `${flag.rollout}% of`;
  return `${share} ${who}`;
}

function Editor({
  flag,
  isNew,
  saving,
  error,
  onChange,
}: {
  flag: Flag;
  isNew: boolean;
  saving: boolean;
  error: unknown;
  onChange: (next: Flag) => void;
}) {
  const set = (patch: Partial<Flag>) => onChange({ ...flag, ...patch });
  const total = flag.variants.reduce((sum, variant) => sum + (variant.weight || 0), 0);
  return (
    <>
      <Field label="Key" hint={isNew ? 'What your code asks for. Lowercase letters, digits, - and _.' : 'The key cannot change: code depends on it.'}>
        <Input
          mono
          autoFocus={isNew}
          disabled={!isNew || saving}
          placeholder="new-checkout"
          value={flag.key}
          onChange={(event) => set({ key: event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '-') })}
        />
      </Field>
      <Field label="Description">
        <Input
          placeholder="What this turns on"
          value={flag.description}
          onChange={(event) => set({ description: event.target.value })}
        />
      </Field>
      <Field label="Rollout" hint="The share of matching visitors who get the flag. Raising it keeps everyone who already had it.">
        <div className="flex items-center gap-3">
          <input
            type="range"
            min={0}
            max={100}
            aria-label="Rollout"
            value={flag.rollout}
            onChange={(event) => set({ rollout: Number(event.target.value) })}
            className="h-1 flex-1 accent-[var(--color-brand)]"
          />
          <div className="relative w-20">
            <Input
              type="number"
              min={0}
              max={100}
              aria-label="Rollout in percent"
              className="tabular pr-6"
              value={String(flag.rollout)}
              onChange={(event) => set({ rollout: Math.min(100, Math.max(0, Math.round(Number(event.target.value) || 0))) })}
            />
            <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-hint text-fg-meta">%</span>
          </div>
        </div>
      </Field>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-label text-fg-secondary">Only for visitors whose</span>
          <Button
            size="sm"
            variant="ghost"
            icon={Plus}
            disabled={flag.conditions.length >= 10}
            onClick={() => set({ conditions: [...flag.conditions, { prop: 'email', op: 'ends_with', value: '' }] })}
          >
            Add condition
          </Button>
        </div>
        {flag.conditions.length === 0 ? (
          <p className="text-hint text-fg-meta">
            No conditions: every visitor can get it. Conditions read what your site passes to{' '}
            <span className="font-mono text-mono">kimmi.identify(id, traits)</span>; use{' '}
            <span className="font-mono text-mono">id</span> for the id itself.
          </p>
        ) : (
          flag.conditions.map((condition, index) => {
            const patch = (next: Partial<typeof condition>) =>
              set({ conditions: flag.conditions.map((entry, at) => (at === index ? { ...entry, ...next } : entry)) });
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own
              <div key={index} className="flex items-center gap-1.5">
                <Input
                  mono
                  aria-label="Trait"
                  placeholder="email"
                  className="w-28"
                  value={condition.prop}
                  onChange={(event) => patch({ prop: event.target.value })}
                />
                <Select label="Comparison" className="w-32 shrink-0" value={condition.op} onChange={(op) => patch({ op })} options={OPS} />
                <Input
                  aria-label="Value"
                  placeholder="@acme.dev"
                  value={condition.value}
                  onChange={(event) => patch({ value: event.target.value })}
                />
                <IconButton
                  icon={X}
                  label="Remove condition"
                  onClick={() => set({ conditions: flag.conditions.filter((_, at) => at !== index) })}
                />
              </div>
            );
          })
        )}
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-label text-fg-secondary">Variants</span>
          <Button
            size="sm"
            variant="ghost"
            icon={Plus}
            disabled={flag.variants.length >= 10}
            onClick={() =>
              set({
                variants:
                  flag.variants.length === 0
                    ? [
                        { key: 'control', weight: 50 },
                        { key: 'test', weight: 50 },
                      ]
                    : [...flag.variants, { key: '', weight: 0 }],
              })
            }
          >
            {flag.variants.length === 0 ? 'Split into variants' : 'Add variant'}
          </Button>
        </div>
        {flag.variants.length === 0 ? (
          <p className="text-hint text-fg-meta">
            None: <span className="font-mono text-mono">kimmi.flag('{flag.key || 'key'}')</span> answers true or false. With
            variants it answers the variant's key, for an A/B test.
          </p>
        ) : (
          <>
            {flag.variants.map((variant, index) => {
              const patch = (next: Partial<typeof variant>) =>
                set({ variants: flag.variants.map((entry, at) => (at === index ? { ...entry, ...next } : entry)) });
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own
                <div key={index} className="flex items-center gap-1.5">
                  <Input
                    mono
                    aria-label="Variant key"
                    placeholder="control"
                    value={variant.key}
                    onChange={(event) => patch({ key: event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '-') })}
                  />
                  <div className="relative w-24 shrink-0">
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      aria-label="Share in percent"
                      className="tabular pr-6"
                      value={String(variant.weight)}
                      onChange={(event) => patch({ weight: Math.min(100, Math.max(0, Math.round(Number(event.target.value) || 0))) })}
                    />
                    <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-hint text-fg-meta">%</span>
                  </div>
                  <IconButton
                    icon={X}
                    label="Remove variant"
                    onClick={() => {
                      const rest = flag.variants.filter((_, at) => at !== index);
                      set({ variants: rest.length < 2 ? [] : rest });
                    }}
                  />
                </div>
              );
            })}
            <p className={total === 100 ? 'text-hint text-fg-meta' : 'text-hint text-danger-fg'}>
              Shares add up to {total}%{total === 100 ? '.' : '; they must add up to 100%.'}
            </p>
          </>
        )}
      </div>
      {error ? <p className="text-hint text-danger-fg">{problem(error)}</p> : null}
    </>
  );
}

export function Flags() {
  const { projectId = '' } = useParams();
  const isAdmin = canManage(useMe().data?.user.role);
  const settings = useProjectSettings(projectId);
  const update = useUpdateProjectSettings(projectId);
  const flags = settings.data?.flags ?? [];

  // `editing` is the key of the flag in the dialog; '' is a new one.
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Flag>(blank);
  const [removing, setRemoving] = useState<Flag | null>(null);

  const open = (flag: Flag | null) => {
    update.reset();
    setDraft(flag ? structuredClone(flag) : blank());
    setEditing(flag ? flag.key : '');
  };

  const save = () => {
    const next = editing === '' ? [...flags, draft] : flags.map((flag) => (flag.key === editing ? draft : flag));
    update.mutate(
      { flags: next },
      {
        onSuccess: () => {
          toast(editing === '' ? 'Flag created' : 'Saved');
          setEditing(null);
        },
      },
    );
  };

  const toggle = (flag: Flag, enabled: boolean) =>
    update.mutate(
      { flags: flags.map((entry) => (entry.key === flag.key ? { ...entry, enabled } : entry)) },
      { onSuccess: () => toast(enabled ? 'Flag turned on' : 'Flag turned off'), onError: (error) => toast(problem(error)) },
    );

  const example = flags[0]?.key ?? 'new-checkout';
  const usage = `// In the browser
if (kimmi.flag('${example}')) {
  showNewCheckout();
}
kimmi.onFlags((flags) => render(flags)); // when the answer arrives, and after identify()

// On your server, with @dimmi/kimmi-node
const flags = await kimmi.flags({ id: user.id, traits: { email: user.email, plan: user.plan } });`;

  return (
    <Page>
      <PageHeader
        title="Feature flags"
        description="Turn features on for some visitors: a share of them, the people who match a trait, or the arms of a test"
        actions={
          isAdmin ? (
            <Button variant="primary" icon={Plus} onClick={() => open(null)}>
              New flag
            </Button>
          ) : null
        }
      />

      {settings.isPending ? (
        <Panel className="overflow-hidden">
          <SkeletonRows count={3} />
        </Panel>
      ) : settings.isError ? (
        <Panel>
          <ErrorNote error={settings.error} onRetry={() => void settings.refetch()} />
        </Panel>
      ) : flags.length === 0 ? (
        <EmptyState
          icon={FlagIcon}
          title="No flags yet"
          description="A flag is a name your code asks about. Who gets it is decided here, on your own server, and can change without a deploy."
          action={
            isAdmin ? (
              <Button variant="primary" icon={Plus} onClick={() => open(null)}>
                New flag
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Panel className="overflow-hidden">
          {flags.map((flag) => (
            <div key={flag.key} className="flex items-center gap-4 border-b border-line-subtle px-4 py-3 last:border-b-0">
              <Switch
                label={`${flag.key} is on`}
                disabled={!isAdmin}
                checked={flag.enabled}
                onChange={(enabled) => toggle(flag, enabled)}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-mono text-mono text-fg">{flag.key}</span>
                  {flag.variants.length > 0 ? <Tag tone="info">{flag.variants.length} variants</Tag> : null}
                  {!flag.enabled ? <Tag>Off</Tag> : null}
                </div>
                <span className="truncate text-hint text-fg-meta">
                  {[flag.description, flag.enabled ? audience(flag) : 'Nobody gets it while it is off'].filter(Boolean).join(' · ')}
                </span>
              </div>
              <div className="hidden w-32 shrink-0 items-center gap-2 sm:flex">
                <span className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-chip">
                  <span
                    className="absolute inset-y-0 left-0 rounded-full bg-brand"
                    style={{ width: `${flag.enabled ? flag.rollout : 0}%` }}
                  />
                </span>
                <span className="tabular w-9 text-right text-hint text-fg-muted">{flag.enabled ? flag.rollout : 0}%</span>
              </div>
              {isAdmin ? (
                <Menu
                  align="end"
                  trigger={<IconButton icon={MoreHorizontal} label="Flag actions" />}
                  actions={[
                    { id: 'edit', label: 'Edit', icon: Pencil, onSelect: () => open(flag) },
                    { id: 'delete', label: 'Delete', icon: Trash2, tone: 'danger', separated: true, onSelect: () => setRemoving(flag) },
                  ]}
                />
              ) : null}
            </div>
          ))}
        </Panel>
      )}

      <div className="mt-3">
        <CodeBlock code={usage} label="Using a flag" />
        <p className="mt-2 text-hint text-fg-meta">
          The rules stay on this server: a browser learns its own answers only. The first read of a flag on a page is tracked
          as a <span className="font-mono text-mono">$flag</span> event, so Analytics shows who saw which variant.
        </p>
      </div>

      <Dialog
        open={editing !== null}
        onOpenChange={(next) => {
          if (!next) setEditing(null);
        }}
        width={520}
        title={editing === '' ? 'New flag' : 'Edit flag'}
        description="Changes reach browsers within a few seconds, on their next page."
        footer={
          <>
            <Button onClick={() => setEditing(null)}>Cancel</Button>
            <Button variant="primary" disabled={update.isPending || !draft.key} onClick={save}>
              {editing === '' ? 'Create flag' : 'Save'}
            </Button>
          </>
        }
      >
        <Editor flag={draft} isNew={editing === ''} saving={update.isPending} error={update.error} onChange={setDraft} />
      </Dialog>

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => {
          if (!next) setRemoving(null);
        }}
        title="Delete this flag?"
        description={
          <>
            Code that asks for <span className="font-mono text-mono">{removing?.key}</span> gets false from then on.
          </>
        }
        confirmLabel="Delete"
        danger
        onConfirm={() => {
          if (!removing) return;
          update.mutate(
            { flags: flags.filter((flag) => flag.key !== removing.key) },
            { onSuccess: () => toast('Flag deleted'), onError: (error) => toast(problem(error)) },
          );
        }}
      />
    </Page>
  );
}
