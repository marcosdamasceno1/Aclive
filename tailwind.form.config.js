/** CSS da página pública de formulário: só as classes que ela usa.
 *  Usa as cores normais do Tailwind (sem o modo escuro do sistema). */
export default {
  content: ['./form.html', './src/pages/PublicForm.tsx', './src/components/forms/**/*.{ts,tsx}'],
  theme: { extend: { colors: { sidebar: '#0f172a' } } },
  plugins: [],
};
