"use client";

import { USER_DIRECTORY_PATH, type DirectoryUser } from "@tayyar/shared";
import { useEffect, useId, useState } from "react";
import { inputClass } from "@/components/ui";
import { api } from "@/lib/api";

/**
 * Username input with suggestions from the user directory (active users,
 * username and display name only). Free text still works.
 */
export function UserPicker({ label, name, required = false, hint }: { label: string; name: string; required?: boolean; hint?: string }) {
  const id = useId();
  const [value, setValue] = useState("");
  const [options, setOptions] = useState<DirectoryUser[]>([]);

  useEffect(() => {
    const q = value.trim();
    if (q.length < 2) return;
    let active = true;
    const timer = setTimeout(() => {
      api<DirectoryUser[]>(`${USER_DIRECTORY_PATH}?${new URLSearchParams({ q })}`).then(
        (users) => active && setOptions(users),
        () => active && setOptions([]),
      );
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [value]);

  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      <input
        id={id}
        name={name}
        required={required}
        list={`${id}-list`}
        autoComplete="off"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className={inputClass}
      />
      <datalist id={`${id}-list`}>
        {options.map((u) => (
          <option key={u.id} value={u.username}>
            {u.displayName}
          </option>
        ))}
      </datalist>
      {hint && (
        <span id={`${id}-hint`} className="text-xs text-muted">
          {hint}
        </span>
      )}
    </div>
  );
}
