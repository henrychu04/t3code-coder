// Coder: only a typed value may leave the dialog, and only on explicit submission.
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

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

it("masks the value until the reveal button is pressed", async () => {
  await using _screen = await render(
    <AddSecretDialog takenNames={[]} onAdd={vi.fn()} close={vi.fn()} />,
  );
  const value = page.getByRole("textbox", { name: "Value" });
  const toggle = page.getByRole("button", { name: "Show Value" });
  const masking = () => getComputedStyle(value.element()).getPropertyValue("-webkit-text-security");

  await userEvent.type(value, "demo_only");
  expect(masking()).toBe("disc");

  await userEvent.click(toggle);
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
  expect(masking()).toBe("none");
  await expect.element(value).toHaveFocus();

  await userEvent.click(toggle);
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  expect(masking()).toBe("disc");
  await expect.element(value).toHaveValue("demo_only");
});
