import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { en } from "../../app/i18n/en";
import { es } from "../../app/i18n/es";
import { PinScreen } from "../../app/components/PinScreen";

// T6.54 (4)+(6): the PIN gate says which PIN it wants, accepts one field, and
// answers every wrong attempt visibly.
type Props = Parameters<typeof PinScreen>[0];
function gate(
  props: Partial<Props> = {},
  lang: "es" | "en" = "es",
  action: () => unknown = () => ({ error: "x", attempt: 1 }),
) {
  const Stub = createRoutesStub([
    {
      id: "root",
      path: "/",
      loader: () => ({ lang, messages: lang === "es" ? es : en }),
      action,
      Component: () => <PinScreen title="Boda" {...props} />,
    },
  ]);
  return render(<Stub initialEntries={["/"]} />);
}
afterEach(cleanup);

describe("T6.54 PIN gate labels", () => {
  it("one label, whichever PIN the album has: 'PIN' (ES and EN), no status note", async () => {
    for (const lang of ["es", "en"] as const) {
      gate({}, lang);
      const input = await screen.findByLabelText("PIN");
      expect((input as HTMLInputElement).type).toBe("password");
      expect(screen.queryByRole("status")).toBeNull();
      cleanup();
    }
  });
  it("one field only (plus the hidden attempt counter)", async () => {
    gate({});
    await screen.findByLabelText("PIN");
    const inputs = [...document.querySelectorAll("input")].filter(
      (i) => i.type !== "hidden",
    );
    expect(inputs).toHaveLength(1);
  });
});

describe("T6.54 wrong PIN feedback", () => {
  const wrong = (attempt: number) => ({
    error: `PIN incorrecto (intento ${attempt})`,
    attempt,
  });
  it("announces the error (alert), marks the field invalid, shakes it, refocuses and carries the attempt", async () => {
    gate({ error: wrong(1).error, attempt: 1 });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("PIN incorrecto (intento 1)");
    const input = screen.getByLabelText("PIN") as HTMLInputElement;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(input.closest("[data-pin-shake]")).toBeTruthy();
    expect(
      (document.querySelector("input[name=attempt]") as HTMLInputElement).value,
    ).toBe("1");
  });
  it("no shake and no alert before any attempt; the counter starts at 0", async () => {
    gate({});
    await screen.findByLabelText("PIN");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.querySelector("[data-pin-shake]")).toBeNull();
    expect(
      (document.querySelector("input[name=attempt]") as HTMLInputElement).value,
    ).toBe("0");
  });
  it("a second wrong attempt replaces the alert node and the field (clears it, restarts the shake)", async () => {
    const Stub = createRoutesStub([
      {
        id: "root",
        path: "/",
        loader: () => ({ lang: "es", messages: es }),
        action: () => ({ ...wrong(2) }),
        Component: ({
          actionData,
        }: {
          actionData?: { error?: string; attempt?: number };
        }) => (
          <PinScreen
            title="Boda"
            error={actionData?.error ?? wrong(1).error}
            attempt={actionData?.attempt ?? 1}
          />
        ),
      },
    ] as never);
    render(<Stub initialEntries={["/"]} />);
    const alert1 = await screen.findByRole("alert");
    const input1 = screen.getByLabelText("PIN") as HTMLInputElement;
    fireEvent.change(input1, { target: { value: "000000" } });
    await act(async () => {
      fireEvent.submit(input1.form!);
    });
    const alert2 = await screen.findByText("PIN incorrecto (intento 2)");
    expect(alert2).not.toBe(alert1);
    const input2 = screen.getByLabelText("PIN") as HTMLInputElement;
    expect(input2).not.toBe(input1);
    expect(input2.value).toBe("");
    expect(document.activeElement).toBe(input2);
  });
  it("while the answer is pending the button is disabled, busy and says it is checking", async () => {
    gate({}, "es", () => new Promise(() => {}));
    const input = (await screen.findByLabelText("PIN")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "123456" } });
    const btn = screen.getByRole("button", {
      name: "Entrar",
    }) as HTMLButtonElement;
    await act(async () => {
      fireEvent.submit(input.form!);
    });
    const busy = (await screen.findByRole("button", {
      name: "Verificando…",
    })) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(btn).toBeTruthy();
  });
});
