import { motion } from 'framer-motion';

// Nothing in this card follows the mouse any more (no tilt, no cursor-follow
// glare): it only fades in.
// FLAT card (2026-11-15): the old 3D layering (preserve-3d + an inner
// translateZ(30px) + a rotateX entrance) made the card itself swallow taps
// meant for the buttons inside it — the buttons showed through the glass
// but never received the click. The card is now plain 2D: same glass look,
// same fade-in, and every button inside it works.
export default function GlassCard({ children, className = '', delay = 0, tone = '' }) {
  // Bloom tone (2026-12-03): when a pastel tone is given, the card renders
  // as a bloom card in that tone instead of the dark glass-3d surface.
  // Without a tone it keeps glass-3d, which the bloom-page overrides turn
  // into a light ivory card.
  const surface = tone ? `bloom-card bloom-card--${tone}` : 'glass-3d';
  return (
    <motion.div
      initial={{ opacity: 0, y: 60, scale: 0.95 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.8, delay, ease: [0.22, 1, 0.36, 1] }}
      className={`${surface} relative overflow-hidden p-6 ${className}`}
    >
      <div>{children}</div>
    </motion.div>
  );
}
