import { useState } from "react";
import {
  commandArgumentsEqual,
  configuredCommandArgs,
  deriveProviderSettingsFields,
  makeCommandArgumentDraftRow,
  nextProviderConfigWithFieldValue,
  type ProviderSettingsFieldModel,
  readProviderConfigBoolean,
  readProviderConfigString,
  readSelectValue,
  reconcileRowsDraft,
  seedRowsDraft,
  type SettingsFormDefinition,
  toCommandArgumentRows,
} from "@t3tools/client-runtime/provider-settings-form";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";

import { Button, InlineButton } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { SecretInput } from "./SecretInput";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsRow } from "./settingsLayout";

function ProviderCommandArguments({
  value,
  onChange,
}: Pick<ProviderSettingsFormProps, "value" | "onChange">) {
  const gt = useGT();
  const args = configuredCommandArgs(value);
  const [storedDraft, setDraft] = useState(() => seedRowsDraft(args, toCommandArgumentRows));
  const draft = reconcileRowsDraft(storedDraft, args, commandArgumentsEqual, (incoming) =>
    toCommandArgumentRows(incoming, storedDraft.rows),
  );
  if (draft !== storedDraft) setDraft(draft);
  const rows = draft.rows;

  const updateArguments = (nextRows: typeof rows) => {
    const next = nextRows.map((row) => row.value);
    setDraft({ rows: nextRows, seen: draft.seen, lastPublished: next });
    const config =
      value !== null && typeof value === "object" ? { ...(value as Record<string, unknown>) } : {};
    onChange({ ...config, commandArgs: next });
  };

  return (
    <SettingsRow
      title={gt`Arguments`}
      description={gt`One literal argument per row, in launch order.`}
      control={
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => updateArguments([...rows, makeCommandArgumentDraftRow("")])}
        >
          <PlusIcon />
          <T>Add argument</T>
        </Button>
      }
    >
      {rows.length > 0 ? (
        <div className="mt-3 min-w-0 space-y-2 pb-2">
          {rows.map((argument, index) => (
            <div key={argument.id} className="flex min-w-0 items-center gap-1.5">
              <DraftInput
                size="sm"
                font="mono"
                value={argument.value}
                onCommit={(next) =>
                  updateArguments(
                    rows.map((current) =>
                      current.id === argument.id ? { ...current, value: next } : current,
                    ),
                  )
                }
                aria-label={gt`Argument ${{ number: index + 1 }}`}
                spellCheck={false}
              />
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-destructive"
                onClick={() =>
                  updateArguments(rows.filter((current) => current.id !== argument.id))
                }
                aria-label={gt`Remove argument ${{ number: index + 1 }}`}
              >
                <XIcon />
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </SettingsRow>
  );
}

interface ProviderSettingsFormProps {
  readonly definition: SettingsFormDefinition;
  readonly value: unknown;
  readonly idPrefix: string;
  readonly onChange: (nextConfig: Record<string, unknown> | undefined) => void;
  // Coder: secret providers are not carried, so there is no `environmentId` for a secret-source
  // picker and a `SettingsSecretValue` field keeps the plain `SecretInput` (#27746).
}

function ProviderSettingsSelect({
  field,
  value,
  inputId,
  size,
  className,
  onChange,
}: {
  readonly field: ProviderSettingsFieldModel;
  readonly value: unknown;
  readonly inputId: string;
  readonly size: "sm" | "xs";
  readonly className?: string | undefined;
  readonly onChange: ProviderSettingsFormProps["onChange"];
}) {
  const options = field.options ?? [];
  const fallback = options[0]?.value ?? "";
  const current = readSelectValue(value, field.key, options);
  const label = options.find((option) => option.value === current)?.label ?? current;
  return (
    <Select
      value={current}
      onValueChange={(next) => {
        if (typeof next !== "string") return;
        onChange(nextProviderConfigWithFieldValue(value, field, next === fallback ? "" : next));
      }}
    >
      <SelectTrigger id={inputId} size={size} className={className} aria-label={field.label}>
        <SelectValue>{label}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function ProviderSettingsTextInput({
  field,
  value,
  inputId,
  descriptionId,
  onChange,
}: {
  readonly field: ProviderSettingsFieldModel;
  readonly value: unknown;
  readonly inputId: string;
  readonly descriptionId: string | undefined;
  readonly onChange: ProviderSettingsFormProps["onChange"];
}) {
  const persisted = readProviderConfigString(value, field.key);
  const [rejectedState, setRejectedState] = useState<{
    readonly persisted: string;
    readonly value: string;
  } | null>(null);
  const rejected =
    rejectedState !== null && rejectedState.persisted === persisted ? rejectedState.value : null;
  if (rejectedState !== null && rejected === null) {
    setRejectedState(null);
  }
  return (
    <div className="flex w-full min-w-0 flex-col gap-1 @min-[32rem]/settings-row:w-56">
      <DraftInput
        dir="ltr"
        id={inputId}
        aria-describedby={descriptionId}
        size="sm"
        className="w-full max-w-full"
        type={field.control === "password" ? "password" : undefined}
        autoComplete={field.control === "password" ? "off" : undefined}
        value={rejected ?? persisted}
        placeholder={field.placeholder}
        onCommit={(next) => {
          const clears = field.clearWhenEmpty === "omit" && next.trim().length === 0;
          if (!clears && field.accepts?.(next) === false) {
            setRejectedState({ persisted, value: next });
            return;
          }
          setRejectedState(null);
          onChange(nextProviderConfigWithFieldValue(value, field, next));
        }}
        aria-invalid={rejected !== null || undefined}
        spellCheck={false}
      />
      {rejected !== null ? (
        <p role="alert" className="text-2xs text-destructive">
          <T>Enter a valid value. It was not saved.</T>
        </p>
      ) : null}
    </div>
  );
}

interface ProviderSettingsFieldRowProps {
  readonly field: ProviderSettingsFieldModel;
  readonly value: unknown;
  readonly idPrefix: string;
  readonly onChange: ProviderSettingsFormProps["onChange"];
}

function ProviderSettingsFieldRow({
  field,
  value,
  idPrefix,
  onChange,
}: ProviderSettingsFieldRowProps) {
  const gt = useGT();
  const inputId = `${idPrefix}-${field.key}`;
  const descriptionContent =
    field.description || field.descriptionLink ? (
      <>
        {field.description}
        {field.descriptionLink ? (
          <>
            {" "}
            <InlineButton
              render={
                <a href={field.descriptionLink.href} target="_blank" rel="noreferrer noopener" />
              }
            >
              {field.descriptionLink.label}
            </InlineButton>
          </>
        ) : null}
      </>
    ) : null;

  const descriptionId = descriptionContent ? `${inputId}-description` : undefined;
  const secretConfigured =
    field.secret === true && readProviderConfigString(value, field.key).length > 0;
  const control =
    field.control === "switch" ? (
      <Switch
        checked={readProviderConfigBoolean(value, field.key, field.defaultBooleanValue)}
        onCheckedChange={(checked) =>
          onChange(nextProviderConfigWithFieldValue(value, field, Boolean(checked)))
        }
        aria-label={field.label}
        aria-describedby={descriptionId}
      />
    ) : field.control === "select" ? (
      <ProviderSettingsSelect
        field={field}
        value={value}
        inputId={inputId}
        size="sm"
        className="w-full max-w-full @min-[32rem]/settings-row:w-56"
        onChange={onChange}
      />
    ) : field.control === "textarea" ? (
      <Textarea
        dir="ltr"
        id={inputId}
        aria-describedby={descriptionId}
        className="w-full max-w-full @min-[32rem]/settings-row:w-[min(24rem,50cqw)]"
        value={readProviderConfigString(value, field.key)}
        onChange={(event) =>
          onChange(nextProviderConfigWithFieldValue(value, field, event.target.value))
        }
        placeholder={field.placeholder}
        spellCheck={false}
      />
    ) : field.secret ? (
      <div className="flex w-full min-w-0 items-center gap-2 @min-[32rem]/settings-row:w-56">
        <SecretInput
          id={inputId}
          aria-describedby={descriptionId}
          size="sm"
          className="min-w-0 flex-1"
          configured={secretConfigured}
          value=""
          onCommit={(next) => onChange(nextProviderConfigWithFieldValue(value, field, next))}
        />
        {secretConfigured ? (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost-destructive"
            onClick={() => onChange(nextProviderConfigWithFieldValue(value, field, ""))}
            aria-label={gt`Clear ${{ field: field.label }}`}
          >
            <XIcon className="size-3.5" />
          </Button>
        ) : null}
      </div>
    ) : (
      <ProviderSettingsTextInput
        field={field}
        value={value}
        inputId={inputId}
        descriptionId={descriptionId}
        onChange={onChange}
      />
    );

  return (
    <SettingsRow
      title={
        field.control === "switch" ? field.label : <label htmlFor={inputId}>{field.label}</label>
      }
      description={
        descriptionContent ? <span id={descriptionId}>{descriptionContent}</span> : undefined
      }
      control={control}
    />
  );
}

export function ProviderSettingsForm({
  definition,
  value,
  idPrefix,
  onChange,
}: ProviderSettingsFormProps) {
  const resolve = useMessages();
  const fields = deriveProviderSettingsFields(definition, value ?? {}, resolve);
  const isLocalAcp =
    definition.driverKind === "acpRegistry" &&
    readProviderConfigString(value, "source") === "local";

  if (fields.length === 0) {
    return null;
  }

  return (
    <>
      {fields.map((field) => (
        <ProviderSettingsFieldRow
          key={field.key}
          field={field}
          value={value}
          idPrefix={idPrefix}
          onChange={onChange}
        />
      ))}
      {isLocalAcp ? <ProviderCommandArguments value={value} onChange={onChange} /> : null}
    </>
  );
}
