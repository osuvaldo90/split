import {
  setThemePreference,
  useThemePreference,
  type ThemePreference,
} from "../lib/theme";

const OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export default function ThemePicker() {
  const preference = useThemePreference();

  return (
    <fieldset>
      <legend className="sr-only">Theme</legend>
      <div className="flex justify-center gap-1">
        {OPTIONS.map(({ value, label }) => (
          <label
            key={value}
            className="relative min-h-[44px] px-4 flex items-center rounded-lg border border-transparent text-sm text-gray-500 dark:text-gray-400 cursor-pointer transition-colors hover:text-gray-700 dark:hover:text-gray-200 has-checked:bg-gray-100 dark:has-checked:bg-gray-700 has-checked:border-gray-500 has-checked:font-medium has-checked:text-gray-900 dark:has-checked:text-gray-100 has-focus-visible:ring-2 has-focus-visible:ring-blue-500"
          >
            <input
              type="radio"
              name="theme"
              value={value}
              checked={preference === value}
              onChange={() => setThemePreference(value)}
              className="sr-only"
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
