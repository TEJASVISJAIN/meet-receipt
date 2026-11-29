"use client";

import { useId, useState } from "react";
import styles from "@/app/landing.module.css";

const CADENCE = [
  { label: "Just once", perYear: 1 },
  { label: "Every month", perYear: 12 },
  { label: "Every other week", perYear: 26 },
  { label: "Every week", perYear: 52 },
  { label: "Every weekday", perYear: 260 },
];
/** Above this a year, the receipt shows the pink end-of-roll stripe. */
const ROLL_RUNNING_OUT = 50_000;

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function Slider(props: { label: string; value: number; min: number; max: number; step: number; display: string; onChange: (value: number) => void }) {
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id}>
        {props.label} <output htmlFor={id}>{props.display}</output>
      </label>
      <input id={id} type="range" min={props.min} max={props.max} step={props.step} value={props.value} onChange={(event) => props.onChange(Number(event.target.value))} />
    </div>
  );
}

/** "Price one of yours": a meeting's cost per instance and per year, rung up as a receipt. */
export function Calculator() {
  const [people, setPeople] = useState(6);
  const [rate, setRate] = useState(90);
  const [minutes, setMinutes] = useState(60);
  const [cadence, setCadence] = useState(3);

  const perMeeting = people * rate * (minutes / 60);
  const { label, perYear } = CADENCE[cadence];
  const yearly = perMeeting * perYear;
  const hoursPerYear = (people * minutes * perYear) / 60;

  return (
    <section className={styles.calculator} aria-labelledby="calculator-heading">
      <div className={styles.calculatorControls}>
        <h2 id="calculator-heading">Price one of yours.</h2>
        <p>Pick a meeting from your week. Meet Receipt does this for every meeting, from your own rate bands and the minutes people were actually in the call.</p>
        <Slider label="People" value={people} min={2} max={30} step={1} display={String(people)} onChange={setPeople} />
        <Slider label="Average cost per person, per hour" value={rate} min={30} max={300} step={5} display={usd.format(rate)} onChange={setRate} />
        <Slider label="Length" value={minutes} min={15} max={180} step={15} display={`${minutes} min`} onChange={setMinutes} />
        <Slider label="How often" value={cadence} min={0} max={CADENCE.length - 1} step={1} display={label} onChange={setCadence} />
      </div>

      <div className={`${styles.paper} ${styles.tally} ${yearly > ROLL_RUNNING_OUT ? styles.rollEnd : ""}`} aria-live="polite">
        <p className={styles.paperHead}>Your meeting</p>
        <p className={styles.line}>
          <span>{people} people x {minutes} min</span>
          <span>{usd.format(perMeeting)}</span>
        </p>
        <p className={styles.line}>
          <span>{label.toLowerCase()}</span>
          <span>x {perYear}</span>
        </p>
        <hr className={styles.rule} />
        <p className={`${styles.line} ${styles.total}`}>
          <span>TOTAL / YEAR</span>
          <span>{usd.format(yearly)}</span>
        </p>
        <p className={styles.small}>{whole.format(hoursPerYear)} hours of people&apos;s time a year.</p>
        {yearly > ROLL_RUNNING_OUT && <p className={styles.small}>The pink stripe is the end of the roll. This one is worth a look.</p>}
      </div>
    </section>
  );
}
