import React, { useState } from 'react';
import { normaliseDisplayName } from '../../collab/identity';

interface Props {
  initial?: string;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}

export const CollabNameModal: React.FC<Props> = ({ initial = '', onConfirm, onCancel }) => {
  const [value, setValue] = useState(initial);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Display name"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 3000,
        background: 'rgba(0,0,0,.6)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm(normaliseDisplayName(value));
        }}
        style={{ background: 'var(--wb-3)', padding: 24, borderRadius: 10, width: 340 }}
      >
        <h2 style={{ marginTop: 0 }}>Your name</h2>
        <p style={{ color: 'var(--wb-11)', fontSize: 13 }}>
          Other people in this project will see this name. It is not a login.
        </p>
        <input
          autoFocus
          value={value}
          maxLength={40}
          placeholder="Guest"
          onChange={(e) => setValue(e.target.value)}
          style={{ width: '100%', boxSizing: 'border-box', padding: 8 }}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit">Join</button>
        </div>
      </form>
    </div>
  );
};
