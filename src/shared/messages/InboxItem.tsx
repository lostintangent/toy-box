import type { ReactNode } from "react";
import { useIsPresent, useReducedMotionConfig } from "motion/react";
import * as m from "motion/react-m";

/** Under AnimatePresence, only new items arrive. A departing item fades before its gap closes. */
export function InboxItem({ children }: { children: ReactNode }) {
  const reduced = useReducedMotionConfig();
  const present = useIsPresent();
  if (reduced && !present) return null;

  return (
    <m.div
      inert={!present}
      className="flow-root overflow-y-clip"
      initial={reduced ? false : { opacity: 0, height: 0, y: 5 }}
      animate={{ opacity: 1, height: "auto", y: 0 }}
      transition={{
        duration: 0.18,
        ease: "easeOut",
        opacity: present ? { delay: 0.09, duration: 0.16 } : { duration: 0.12 },
        height: { delay: 0.06, duration: 0.22, ease: [0.22, 1, 0.36, 1] },
      }}
      exit={{ opacity: 0, height: 0 }}
    >
      {children}
    </m.div>
  );
}
