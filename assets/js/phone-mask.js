// Máscara de telefone brasileiro: formata enquanto a pessoa digita,
// no padrão (11) 98276-1679, e limita a 11 dígitos (DDD + número).
// Basta marcar o campo com data-phone no HTML.

function formatPhone(value) {
  const digits = value.replace(/\D/g, '').slice(0, 11);
  if (digits.length <= 2) return digits ? `(${digits}` : '';
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10)
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

document.querySelectorAll('input[data-phone]').forEach((input) => {
  input.maxLength = 15;
  input.addEventListener('input', () => {
    input.value = formatPhone(input.value);
  });
  if (input.value) input.value = formatPhone(input.value);
});
