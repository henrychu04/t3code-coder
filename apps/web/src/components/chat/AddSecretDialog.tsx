import {
  detectPastedSecret,
  pastedSecretNameProblem,
  secretRequestPrivacyNote,
  type PastedSecretSource,
} from "@t3tools/client-runtime/secret-request";
import { T, useGT, useMessages } from "gt-react";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon } from "../ui/input-group";
import { Label } from "../ui/label";
import { SecretInput } from "../settings/SecretInput";

const EXAMPLE_KEY_NAME = "API_KEY";
// Coder: only the typed value, without a secret provider picker.
export function AddSecretDialog(props: {
  readonly takenNames: readonly string[];
  readonly onAdd: (name: string, secret: PastedSecretSource) => void;
  readonly close: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const formId = useId();
  const [value, setValue] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const valueLabel = gt({ context: "noun, the secret's value" })`Value`;
  const trimmedValue = value.trim();
  const trimmedName = name.trim();
  const problem =
    trimmedName === "" ? null : pastedSecretNameProblem(trimmedName, props.takenNames);
  const canAdd = trimmedValue !== "" && trimmedName !== "" && problem === null;
  const submit = () => {
    if (!canAdd) return;
    // A pasted `NAME=value` line saves only the key.
    props.onAdd(trimmedName, { value: detectPastedSecret(trimmedValue)?.value ?? trimmedValue });
    props.close();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && props.close()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Add a secret</T>
          </DialogTitle>
          <DialogDescription>
            {secretRequestPrivacyNote({ delivery: "file" }, messages)}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-value`}>
                <T>Value</T>
              </Label>
              <InputGroup>
                <SecretInput
                  unstyled
                  revealed={revealed}
                  id={`${formId}-value`}
                  autoFocus
                  placeholder={gt`Paste the secret`}
                  maxLength={4096}
                  value={value}
                  onChange={(event) => {
                    const next = event.currentTarget.value;
                    setValue(next);
                    if (!nameEdited) setName(detectPastedSecret(next)?.name ?? "");
                  }}
                />
                <InputGroupAddon align="inline-end">
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Show ${{ label: valueLabel }}`}
                    aria-pressed={revealed}
                    // Keep focus, and the caret, in the input.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setRevealed((current) => !current)}
                  >
                    {revealed ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
                  </Button>
                </InputGroupAddon>
              </InputGroup>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-name`}>
                <T>Name</T>
              </Label>
              <Input
                id={`${formId}-name`}
                font="mono"
                placeholder={EXAMPLE_KEY_NAME}
                autoComplete="off"
                spellCheck={false}
                value={name}
                onChange={(event) => {
                  setName(event.currentTarget.value);
                  setNameEdited(true);
                }}
              />
              {problem === "taken" ? (
                <p className="text-sm text-warning-foreground">
                  <T>This message already has a key with that name.</T>
                </p>
              ) : problem === "invalid" ? (
                <p className="text-sm text-muted-foreground">
                  <T>Use letters, digits and underscores, starting with a letter or underscore.</T>
                </p>
              ) : null}
            </div>
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={props.close}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={!canAdd}>
            <T>Add to message</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
