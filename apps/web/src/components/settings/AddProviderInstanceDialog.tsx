import { useAtomValue } from "@effect/atom-react";
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  defaultNewProviderName,
  newProviderInstance,
  newProviderInstanceId,
  newProviderInstanceIdProblem,
  newProviderNameProblem,
  takenProviderInstanceIds,
} from "@t3tools/client-runtime/new-provider";
import { deriveProviderInstanceRows } from "@t3tools/client-runtime/provider-instance-settings";
import { deriveProviderSettingsFields } from "@t3tools/client-runtime/provider-settings-form";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";
import { T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Dialog } from "../ui/dialog";
import { Input } from "../ui/input";
import { RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup, WizardSteps } from "../ui/wizard";
import { ProviderAccentColorPicker } from "./ProviderAccentColorPicker";
import { providerClients } from "./providerDriverMeta";
import { ProviderSettingsForm } from "./ProviderSettingsForm";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";

// Coder: only the workspace drivers can be added, configured against the workspace's CLI. Kilo Code
// is a plain choice beside the others, running its local command: there is no ACP registry search,
// ChatGPT account connection, managed Codex install, or sign-in step after adding; API credentials
// are configured in the workspace. All are first-class, so none is marked `featured: false`.
const PROVIDER_OPTIONS = providerClients.definitions;
const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("codex");

interface Draft {
  /** Null while the name is the suggested one. */
  readonly label: string | null;
  readonly accentColor: string;
  /** Null while the ID follows the name. */
  readonly instanceIdOverride: string | null;
  readonly config: Record<string, unknown> | undefined;
}

const NEW_DRAFT: Draft = {
  label: null,
  accentColor: "",
  instanceIdOverride: null,
  config: undefined,
};

function ProviderOptionGrid({
  options,
  added,
  value,
  disabled,
  onValueChange,
}: {
  readonly options: ReadonlyArray<ProviderClientDefinition>;
  readonly added: ReadonlySet<string>;
  readonly value: ProviderDriverKind | null;
  readonly disabled: boolean;
  readonly onValueChange: (value: string) => void;
}) {
  const gt = useGT();
  return (
    <RadioGroup
      aria-label={gt({ context: "wizard step" })`Provider`}
      disabled={disabled}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next);
      }}
      className="grid grid-cols-1 sm:grid-cols-2"
    >
      {options.map((option) => (
        <RadioPrimitive.Root
          key={option.driverKind}
          value={option.driverKind}
          className="relative flex min-h-11 cursor-pointer items-center gap-3 rounded-lg bg-card px-3 py-2 text-left text-muted-foreground outline-none ring-1 ring-black/5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-checked:bg-primary/8 data-checked:text-foreground data-checked:ring-2 data-checked:ring-inset data-checked:ring-primary data-checked:hover:bg-primary/8 dark:bg-white/3 dark:ring-white/5 dark:hover:bg-white/5 dark:data-checked:bg-primary/15 dark:data-checked:ring-primary dark:data-checked:hover:bg-primary/15"
        >
          <ProviderInstanceIcon
            driverKind={option.driverKind}
            displayName={option.label}
            iconClassName="size-4"
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {option.label}
          </span>
          {option.badgeLabel ? (
            <Badge variant="warning" size="sm">
              {option.badgeLabel}
            </Badge>
          ) : null}
          {added.has(option.driverKind) ? (
            <span className="text-xs text-muted-foreground">
              {gt({ context: "provider is already set up" })`Added`}
            </span>
          ) : null}
          <RadioPrimitive.Indicator
            className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
            aria-hidden
          >
            <CheckIcon className="size-3.5 shrink-0" />
          </RadioPrimitive.Indicator>
        </RadioPrimitive.Root>
      ))}
    </RadioGroup>
  );
}

interface AddProviderInstanceDialogProps {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => void;
}

export function AddProviderInstanceDialog({
  open,
  environmentId,
  environmentLabel,
  onOpenChange,
  onCreated,
}: AddProviderInstanceDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const settings = useEnvironmentSettings(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const serverProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const addedDrivers = new Set<string>(
    deriveProviderInstanceRows(settings, serverProviders).map((row) => row.driver),
  );

  const [step, setStep] = useState(0);
  const [driver, setDriver] = useState<ProviderDriverKind>(
    () =>
      (
        PROVIDER_OPTIONS.find((option) => !addedDrivers.has(option.driverKind)) ??
        PROVIDER_OPTIONS[0]
      )?.driverKind ?? DEFAULT_DRIVER_KIND,
  );
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const popupRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  // Closing doesn't stop a save on its way, so its result then goes to a toast.
  const closed = useRef(false);

  const definition = providerClients.get(driver) ?? PROVIDER_OPTIONS[0]!;
  const draft = drafts[driver] ?? NEW_DRAFT;
  const updateDraft = (patch: Partial<Draft>) => {
    setSaveError(null);
    setDrafts((existing) => ({
      ...existing,
      [driver]: { ...(existing[driver] ?? NEW_DRAFT), ...patch },
    }));
  };

  const taken = takenProviderInstanceIds(settings);
  const suggestedLabel = defaultNewProviderName(driver, taken);
  const label = draft.label ?? suggestedLabel;
  const instanceId = newProviderInstanceId(
    {
      driver,
      // The suggestion already carries the free number, which the ID would otherwise repeat.
      label: draft.label ?? definition.label,
      instanceIdOverride: draft.instanceIdOverride,
    },
    taken,
  );
  const idProblem = newProviderInstanceIdProblem(instanceId, taken, m);
  const shownIdProblem = attempted || draft.instanceIdOverride !== null ? idProblem : null;
  const nameProblem =
    idProblem === null
      ? newProviderNameProblem({ driver, label }, ProviderInstanceId.make(instanceId), m)
      : label.trim() === ""
        ? gt`Enter a name.`
        : null;
  const shownNameProblem = attempted ? nameProblem : null;

  const close = () => {
    closed.current = true;
    onOpenChange(false);
  };

  const openDetails = () => {
    // Rendered before focusing: the name field exists only once the step shows.
    flushSync(() => {
      setSaveError(null);
      setStep(1);
    });
    // From the top, so a narrow screen doesn't open past what comes before the name.
    formRef.current?.scrollIntoView({ block: "start" });
    nameRef.current?.focus({ preventScroll: true });
    nameRef.current?.select();
  };

  const goBack = () => {
    if (isSaving) return;
    setStep(0);
  };

  const handleSave = async () => {
    if (isSaving) return;
    const firstInvalid = () =>
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? null;
    const hasProblem = idProblem !== null || nameProblem !== null;
    // A provider field keeps text it rejected to itself, so the page is asked for those.
    if (hasProblem || firstInvalid() !== null) {
      flushSync(() => {
        setAttempted(true);
        if (idProblem !== null || firstInvalid()?.closest("[data-advanced]")) setAdvancedOpen(true);
      });
      firstInvalid()?.focus();
      return;
    }

    setIsSaving(true);
    setSaveError(null);
    const id = ProviderInstanceId.make(instanceId);
    const name = label.trim();
    const result = await persistProviderInstance({
      operation: "create",
      instanceId: id,
      instance: newProviderInstance({ ...draft, driver, label }),
    });
    setIsSaving(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      const message =
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`The settings update failed.`;
      if (closed.current) {
        toastManager.add({
          type: "error",
          title: gt`Could not add ${{ provider: name }}`,
          description: message,
        });
      } else {
        setSaveError(message);
      }
      return;
    }
    onCreated?.(id, driver);
    toastManager.add({ type: "success", title: gt`${{ provider: name }} added` });
    if (!closed.current) close();
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleSave();
  };
  // Fields that save on blur keep Enter to themselves. They have blurred by now, so once their text
  // is in the draft, Enter submits from them too.
  const handleFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    const { target } = event;
    if (event.key !== "Enter" || !event.defaultPrevented || event.repeat) return;
    if (!(target instanceof HTMLInputElement) || !event.currentTarget.contains(target)) return;
    const form = event.currentTarget;
    flushSync(() => setSaveError(null));
    form.requestSubmit();
  };

  const setConfig = (config: Record<string, unknown> | undefined) => updateDraft({ config });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <WizardPopup
        ref={popupRef}
        size="wide"
        initialFocus={(openType) =>
          openType === "touch"
            ? popupRef.current
            : (popupRef.current?.querySelector<HTMLElement>('[role="radio"][data-checked]') ?? true)
        }
      >
        <WizardHeader
          title={gt`Add provider`}
          description={
            <T>
              Add an account or configure a provider on <Var>{environmentLabel}</Var>.
            </T>
          }
        >
          <WizardSteps
            steps={[
              gt({ context: "wizard step" })`Provider`,
              gt({ context: "wizard step" })`Details`,
            ]}
            currentStep={step}
            summaries={[definition.label, null]}
            showSummaries
            isStepDisabled={() => isSaving}
            onStepChange={(next) => {
              if (next === step) return;
              if (next === 0) goBack();
              else openDetails();
            }}
          />
        </WizardHeader>

        <WizardPanel>
          {step === 0 ? (
            <ProviderOptionGrid
              options={PROVIDER_OPTIONS}
              added={addedDrivers}
              value={driver}
              disabled={false}
              onValueChange={(value) => {
                setDriver(ProviderDriverKind.make(value));
                setAdvancedOpen(false);
                setAttempted(false);
              }}
            />
          ) : null}

          {/* Stays mounted behind step one, so Back loses nothing, not even unfinished rows. */}
          <form
            key={driver}
            id={formId}
            ref={formRef}
            noValidate
            className={cn("grid scroll-mt-5 gap-4", step === 0 && "hidden")}
            onSubmit={handleSubmit}
            onKeyDown={handleFormKeyDown}
          >
            <SettingsGroup>
              <SettingsRow
                title={
                  <label htmlFor="add-provider-label">
                    {gt({ context: "noun, display name" })`Name`}
                  </label>
                }
                status={
                  shownNameProblem ? (
                    <span id="add-provider-label-error" role="alert" className="text-destructive">
                      {shownNameProblem}
                    </span>
                  ) : undefined
                }
                control={
                  <Input
                    ref={nameRef}
                    id="add-provider-label"
                    aria-describedby={shownNameProblem ? "add-provider-label-error" : undefined}
                    aria-invalid={shownNameProblem !== null}
                    size="sm"
                    className="w-full @min-[32rem]/settings-row:w-56"
                    placeholder={gt`e.g. Work`}
                    value={label}
                    onChange={(event) => updateDraft({ label: event.target.value })}
                  />
                }
              />
              <SettingsRow
                title={gt`Accent color`}
                description={gt`Optional marker shown in the picker.`}
                control={
                  <ProviderAccentColorPicker
                    displayName={label || definition.label}
                    value={draft.accentColor || undefined}
                    onCommit={(accentColor) => updateDraft({ accentColor })}
                    layout="inline"
                  />
                }
              />
            </SettingsGroup>

            <Collapsible
              data-advanced
              open={advancedOpen}
              onOpenChange={(next) => setAdvancedOpen(next)}
            >
              <CollapsibleTrigger render={<Button size="sm" variant="ghost" className="w-fit" />}>
                <ChevronRightIcon
                  aria-hidden
                  className={cn("transition-transform", advancedOpen && "rotate-90")}
                />
                {gt({ context: "section of optional provider settings" })`Advanced`}
              </CollapsibleTrigger>
              {/* WizardPanel already animates its height, so the fold opens without its own. */}
              <CollapsiblePanel animate={false} keepMounted>
                <SettingsGroup className="mt-2">
                  <SettingsRow
                    title={
                      <label htmlFor="add-provider-instance-id">
                        <T>Instance ID</T>
                      </label>
                    }
                    description={
                      <span id="add-provider-instance-id-description">
                        <T>How settings files refer to this provider. It can't be changed later.</T>
                      </span>
                    }
                    status={
                      shownIdProblem ? (
                        <span
                          id="add-provider-instance-id-error"
                          role="alert"
                          className="text-destructive"
                        >
                          {shownIdProblem}
                        </span>
                      ) : undefined
                    }
                    control={
                      <Input
                        dir="ltr"
                        id="add-provider-instance-id"
                        aria-describedby={
                          shownIdProblem
                            ? "add-provider-instance-id-description add-provider-instance-id-error"
                            : "add-provider-instance-id-description"
                        }
                        aria-invalid={shownIdProblem !== null}
                        size="sm"
                        className="w-full @min-[32rem]/settings-row:w-56"
                        spellCheck={false}
                        value={instanceId}
                        onChange={(event) =>
                          updateDraft({ instanceIdOverride: event.target.value })
                        }
                      />
                    }
                  />
                  {deriveProviderSettingsFields(definition, undefined, m).length > 0 ? (
                    <ProviderSettingsForm
                      definition={definition}
                      value={draft.config}
                      idPrefix={`add-provider-${driver}`}
                      onChange={setConfig}
                    />
                  ) : null}
                </SettingsGroup>
              </CollapsiblePanel>
            </Collapsible>
          </form>
        </WizardPanel>

        {saveError !== null ? (
          <div className="px-6 pt-4">
            <Alert variant="error">
              <AlertDescription>{saveError}</AlertDescription>
            </Alert>
          </div>
        ) : null}
        <WizardFooter>
          <Button
            size="sm"
            variant="ghost"
            disabled={isSaving}
            onClick={step === 0 ? close : goBack}
          >
            {step === 0 ? gt`Cancel` : gt`Back`}
          </Button>
          {step === 1 ? (
            <Button key="add" type="submit" form={formId} size="sm" disabled={isSaving}>
              {isSaving ? (
                <>
                  <Spinner aria-hidden />
                  <T>Adding…</T>
                </>
              ) : (
                <T>Add provider</T>
              )}
            </Button>
          ) : (
            <Button key="next" size="sm" onClick={openDetails}>
              <T>Next</T>
            </Button>
          )}
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}
