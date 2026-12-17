import React from 'react';

export type SecretInputProps = React.InputHTMLAttributes<HTMLInputElement>;

const SecretInput: React.FC<SecretInputProps> = (props) => {
  return (
    <input
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      {...props}
    />
  );
};

export default SecretInput;