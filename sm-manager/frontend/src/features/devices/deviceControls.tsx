import { useId, useRef, useState } from "react";
import { Check, Power, X } from "lucide-react";
import type { ConnectedDevice, Control } from "../../../../packages/device-dashboard";
import { api } from "../../lib/api";

export const endpoint = "/api/device-dashboard";

type Send = (control: Control, value?: boolean | string | number) => Promise<boolean>;

export function Setting({ control, send }: { control: Control; send: Send }) {
  const id = useId();
  const colourInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  if (control.kind === "power") {
    return (
      <button
        type="button"
        className="dd-power"
        role="switch"
        aria-label="Power"
        aria-checked={control.value}
        onClick={() => void send(control, !control.value)}
      >
        <Power size={15} />
        {control.value ? "On" : "Off"}
      </button>
    );
  }
  if (control.kind === "button")
    return (
      <button type="button" className="dd-command" onClick={() => void send(control)}>
        {control.label}
      </button>
    );
  if (control.kind === "choice")
    return (
      <div className="dd-setting">
        <label htmlFor={id}>{control.label}</label>
        <select
          id={id}
          value={control.options.includes(control.value ?? "") ? control.value! : ""}
          onChange={(e) => void send(control, e.target.value)}
        >
          <option value="" disabled>
            {control.key === "preset" ? "No preset" : "Choose…"}
          </option>
          {control.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </div>
    );

  const isRange = control.kind === "range";
  const displayed = draft ?? control.value;
  const choosingColour = !isRange && displayed === null;
  return (
    <form
      className="dd-edit"
      onSubmit={async (e) => {
        e.preventDefault();
        if (draft !== null && (await send(control, isRange ? Number(draft) : draft))) setDraft(null);
      }}
    >
      <label htmlFor={id}>{!isRange && draft !== null ? "New colour" : control.label}</label>
      {isRange && <output htmlFor={id}>{displayed === null ? "—" : displayed + " " + control.unit}</output>}
      <div className="dd-edit-line">
        {isRange ? (
          <input
            id={id}
            type="range"
            min={control.min}
            max={control.max}
            step={control.step}
            value={displayed ?? control.min}
            onChange={(e) => setDraft(e.target.value)}
          />
        ) : (
          <>
            {choosingColour && (
              <button
                type="button"
                className="dd-pick"
                onClick={() => {
                  setDraft("#ffffff");
                  colourInput.current?.click();
                }}
              >
                Choose colour…
              </button>
            )}
            <input
              id={id}
              ref={colourInput}
              type="color"
              hidden={choosingColour}
              value={displayed ?? "#ffffff"}
              onChange={(e) => setDraft(e.target.value)}
            />
            {draft !== null && (
              <button
                type="button"
                className="dd-apply"
                aria-label="Discard colour edit"
                onClick={() => setDraft(null)}
              >
                <X size={16} />
              </button>
            )}
          </>
        )}
        <button
          type="submit"
          className="dd-apply"
          disabled={draft === null}
          aria-label={`Apply ${control.label.toLowerCase()}`}
          title={`Apply ${control.label.toLowerCase()}`}
        >
          <Check size={16} />
        </button>
      </div>
    </form>
  );
}

export function useDeviceCommand(device: ConnectedDevice, refresh: () => void) {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [notice, setNotice] = useState({ text: "", error: false });
  const send: Send = async (control, value) => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setNotice({ text: "Sending…", error: false });
    try {
      await api(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "x-st-device-control": "1" },
        body: JSON.stringify({ device: device.id, control: control.key, value }),
      });
      setNotice({ text: `${control.label} command sent.`, error: false });
      return true;
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Command failed.", error: true });
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
      refresh();
    }
  };
  return { busy, notice, send };
}
