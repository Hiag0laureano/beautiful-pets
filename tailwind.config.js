/** @type {import('tailwindcss').Config} */
// Tokens da marca: os mesmos valores das variáveis CSS em
// assets/css/style.css e admin.css. O rosa forte (strong) é a versão
// escurecida para contraste WCAG AA com texto branco (4,84:1);
// o rosa claro (bow) continua decorativo, sempre com texto navy.
module.exports = {
  content: ['./index.html', './404.html', './pages/*.html', './assets/js/*.js'],
  safelist: [
    // Classes montadas ou alternadas em tempo de execução (JS).
    'hidden',
    'col-span-2',
    'mobile-nav-active',
    'selected',
    'active',
    // status-*/pill-* são classes próprias de style.css/admin.css,
    // não utilitários: não precisam de safelist aqui.
  ],
  theme: {
    extend: {
      colors: {
        deep: '#0A3454',
        bath: '#17617A',
        baby: '#CDE8F5',
        lilac: '#A996DD',
        bow: '#FFB7C5',
        strong: '#BE4678',
        butter: '#FFD166',
        cream: '#FFFAF2',
      },
      fontFamily: {
        display: ['Chewy', 'cursive'],
        sans: ['Manrope', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        card: '2rem',
        panel: '2.2rem',
      },
    },
  },
  plugins: [],
};
