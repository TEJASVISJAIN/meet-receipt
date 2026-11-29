"use client";

import { useEffect, useState } from "react";
import styles from "@/app/landing.module.css";

const PEOPLE = 7;
const HOURLY = 95;
const PER_SECOND = (PEOPLE * HOURLY) / 3600;

/**
 * The pole display: what one ordinary meeting costs while you read this page. Ticks ten times a
 * second, or once a second for people who prefer reduced motion.
 */
export function LiveMeter() {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const started = performance.now();
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setInterval(() => setSeconds((performance.now() - started) / 1000), calm ? 1000 : 100);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <section className={styles.meter} aria-labelledby="meter-heading">
      <div className={styles.meterText}>
        <h2 id="meter-heading">This is happening somewhere right now.</h2>
        <p>
          Seven people in a planning review, at an average of ${HOURLY} an hour each. That&apos;s ${PER_SECOND.toFixed(2)} every second, for as long as it runs.
        </p>
      </div>
      <div className={styles.display} role="timer" aria-live="off" aria-label="Cost of that meeting since you opened this page">
        <span className={styles.displayLabel}>Since you opened this page</span>
        <span className={styles.displayDigits}>${(seconds * PER_SECOND).toFixed(2)}</span>
      </div>
    </section>
  );
}
