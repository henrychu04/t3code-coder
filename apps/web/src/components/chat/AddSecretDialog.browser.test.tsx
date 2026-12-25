// Coder: only a typed value may leave the dialog, and only on explicit submission.
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { AddSecretDialog } from "./AddSecretDialog";

it("accepts a typed value under a fresh name without a provider picker", async () => {
  const onAdd = vi.fn();
  const close = vi.fn();
  await using _dialog = await render(
    <AddSecretDialog takenNames={["TAKEN"]} onAdd={onAdd} close={close} />,
  );
  const value = page.getByRole("textbox", { name: "Value" });
  const name = page.getByRole("textbox", { name: "Name" });
  const submit = page.getByRole("button", { name: "Add to message" });
  await expect.element(page.getByRole("combobox")).not.toBeInTheDocument();
  await expect.element(value).toHaveAttribute("autocomplete", "off");
  await value.fill("typed-value-sentinel");
  await name.fill("TAKEN");
  await expect.element(submit).toBeDisabled();
  expect(onAdd).not.toHaveBeenCalled();
  await name.fill("SERVICE_KEY");
  await submit.click();
  expect(onAdd).toHaveBeenCalledExactlyOnceWith("SERVICE_KEY", { value: "typed-value-sentinel" });
  expect(close).toHaveBeenCalledOnce();
});
