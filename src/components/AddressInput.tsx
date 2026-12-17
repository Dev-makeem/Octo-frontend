import React from 'react';

export type AddressInputProps = React.InputHTMLAttributes<HTMLInputElement>;

const AddressInput = React.forwardRef<HTMLInputElement, AddressInputProps>(
  ({ spellCheck = false, autoCapitalize = 'off', autoCorrect = 'off', ...props }, ref) => (
    <input
      ref={ref}
      spellCheck={spellCheck}
      autoCapitalize={autoCapitalize}
      autoCorrect={autoCorrect}
      {...props}
    />
  ),
);

AddressInput.displayName = 'AddressInput';

export default AddressInput;