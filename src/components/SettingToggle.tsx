type Props = {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  status?: string;
};

export function SettingToggle({label, description, checked, onChange, status}: Props) {
  return (
    <label className="setting-toggle">
      <span className="setting-copy">
        <strong>{label}</strong>
        <small>{description}</small>
        {status ? <small className="setting-status mono">{status}</small> : null}
      </span>
      <input type="checkbox" role="switch" className="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}
