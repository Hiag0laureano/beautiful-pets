// Beautiful Pets — comparador "antes e depois" da galeria.
// Cada cartão tem um input range cobrindo a foto: arrastar com o
// mouse ou com o dedo move a linha divisória, e as setas do
// teclado fazem o mesmo quando o controle está focado. O valor
// vira a variável --pos, que o CSS usa para recortar a foto do
// "antes" e posicionar a linha e a alça. Os selos ANTES/DEPOIS
// acompanham: quando um lado some da foto, o selo dele some junto
// (começa a apagar quando restam menos de 18% daquele lado e
// desaparece de vez no extremo).

document.querySelectorAll('.compare').forEach((compare) => {
  const range = compare.querySelector('.compare-range');
  if (!range) return;

  const sync = () => {
    const antes = Number(range.value); // % do "antes" visível
    const depois = 100 - antes; // % do "depois" visível
    compare.style.setProperty('--pos', `${antes}%`);
    compare.style.setProperty('--badge-antes', Math.min(1, antes / 18));
    compare.style.setProperty('--badge-depois', Math.min(1, depois / 18));
    range.setAttribute('aria-valuetext', `${antes}% do antes visível`);
  };

  range.addEventListener('input', sync);
  sync();
});
