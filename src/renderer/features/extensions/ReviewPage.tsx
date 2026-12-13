import { useEffect, useState } from "react";
import { Radio, RadioGroup } from "react-aria-components";
import { APP_NAME } from "../../../shared/app-identity";
import type { PackageFinding, PackageListing, PackageReview, ReviewPlan } from "../../../shared/extension-packages";
import { errorMessage } from "../../core/errors";
import { Button } from "../../ui/controls";
import { CheckIcon, ChevronLeftIcon, FilesIcon, ListChecksIcon, SearchIcon } from "../../ui/icons";
import { SettingsCard } from "../settings/settings-ui";
import { continueBuilding } from "./build-session";
import { findingText, REVIEW_HELP, REVIEW_RESULT } from "./review-store";

const PASS_STATE: Record<PackageReview["passes"][number]["state"], string> = { waiting: "Not yet", running: "Being asked", done: "Answered", found: "Found a problem", undone: "No answer that counts" };
const PARTS: { part: ReviewPlan["sources"][number]["part"]; label: string }[] = [
  { part: "package", label: "The extension's files" }, { part: "evidence", label: "What was recorded of its program" }, { part: "earlier", label: "From earlier reviews, for the last request" },
];
const number = new Intl.NumberFormat("en-US");

function Findings({ label, items }: { label: string; items: PackageFinding[] }) {
  return <><h4>{label}</h4><ul className="extension-findings" aria-label={label}>{items.map((finding, index) => <li key={index}><code>{finding.check}</code> {findingText(finding)}</li>)}</ul></>;
}

/** How the last review went, or how far the one that runs has come. */
function Result({ item, review, run }: { item: PackageListing; review: PackageReview; run: (action: () => Promise<unknown>) => void }) {
  const waits = (item.next ?? item.state) === "waiting-for-approval";
  return <SettingsCard title={REVIEW_RESULT[review.state]} description={`By ${review.reviewer}${review.sameAsBuilder ? ", the harness that also built this extension" : ""}`} icon={<ListChecksIcon size={16} />}>
    <div className="review-result" data-state={review.state}>
      <p aria-live="polite">{REVIEW_HELP[review.state]}{review.outdated && " The extension has changed since, so this is about a version that is no longer in its folder."}</p>
      {review.passes.length > 0 && <ol className="review-passes" aria-label="Passes">{review.passes.map((pass) => <li key={pass.label} data-state={pass.state}>
        <span>{pass.label}</span><small>{pass.problem ?? PASS_STATE[pass.state]}</small>
      </li>)}</ol>}
      {review.state === "failed" && <Findings label="What was found" items={item.findings} />}
      {(item.next ?? item.state) === "review-failed" && <Button className="primary-button" onPress={() => run(() => continueBuilding(item.folder))}>Continue building</Button>}
      {review.notes.length > 0 && <Findings label="Minor notes" items={review.notes} />}
      {review.state === "running" && <Button onPress={() => run(() => window.workbench.packages.stopReview(item.folder))}>Stop review</Button>}
      {waits && <Button className="primary-button" onPress={() => run(() => window.workbench.packages.requestApproval(item.folder))}>Allow…</Button>}
    </div>
  </SettingsCard>;
}

/** What a review would send, every screen of it, and the choice of who reads it. */
function Start({ plan, run }: { plan: ReviewPlan; run: (action: () => Promise<unknown>) => void }) {
  const [chosen, setChosen] = useState(plan.suggested);
  const [busy, setBusy] = useState(false);
  const reviewer = plan.reviewers.find(({ id }) => id === chosen);
  const start = async () => {
    if (!reviewer) return;
    setBusy(true);
    try { await window.workbench.packages.startReview(plan.folder, reviewer.id, plan.id); }
    finally { setBusy(false); }
  };
  return <>
    <SettingsCard title="Who reviews it" description="A harness with a model that had no part in building the extension. A different one than the builder's is better." icon={<SearchIcon size={16} />}>
      <RadioGroup aria-label="Reviewer" className="review-choices" value={chosen ?? null} onChange={setChosen}>
        {plan.reviewers.map(({ id, label, model, effort, unavailable, builder }) => <Radio key={id} value={id} isDisabled={Boolean(unavailable)} className="review-choice">
          <span className="theme-option-label"><span className="radio-mark" aria-hidden="true"><CheckIcon size={10} /></span>{label}
            <small>{unavailable ?? [model, effort && `${effort} effort`, builder && "built this extension"].filter(Boolean).join(" · ")}</small></span>
        </Radio>)}
      </RadioGroup>
      <div className="review-start">
        {plan.suggested === undefined ? <p>A review needs one of these. Install it, or turn it on in AI providers.</p>
          : reviewer && <p>{reviewer.resumes ? `Asks for the ${reviewer.requests === 1 ? "pass that has" : `${reviewer.requests} passes that have`} no answer yet: ${reviewer.requests === 1 ? "1 request" : `${reviewer.requests} requests`}.`
            : `Sends ${reviewer.requests} requests, about ${number.format(Math.ceil(plan.characters / 1000) * 1000)} characters in all: ${plan.passes.join(", ")}. The last one tests the reviewer, with a copy that ${APP_NAME} breaks on purpose.`} They count towards your plan, or are charged to your account with it. {APP_NAME} asks once more before it sends anything.</p>}
        <Button className="primary-button" isDisabled={!reviewer || busy} onPress={() => run(start)}>{reviewer?.resumes ? "Continue review…" : "Start review…"}</Button>
      </div>
    </SettingsCard>
    <SettingsCard title="What is sent" description="Every file and screen the reviewers read. Names, paths, email addresses and likely secrets were replaced in the recordings. Look through them for anything else you don't want to send." icon={<FilesIcon size={16} />}>
      <p className="settings-row-help">Not tested: {plan.notTested.join(", ") || "nothing"}.</p>
      {PARTS.map(({ part, label }) => {
        const sources = plan.sources.filter((source) => source.part === part);
        return sources.length > 0 && <section key={part} className="recording-list review-sources" aria-label={label}>
          <h4>{label}</h4>
          <ul>{sources.map(({ name, about, text }) => <li key={name}><details><summary><span>{name}</span><small>{about}</small></summary><pre tabIndex={0}>{text.trimEnd()}</pre></details></li>)}</ul>
        </section>;
      })}
    </SettingsCard>
  </>;
}

/** The review of one package: what it would send, how far it is, and what it found. The main process decides everything in it. */
export function ReviewPage({ item, onBack }: { item: PackageListing; onBack: () => void }) {
  const { folder, title, review } = item;
  const ready = (item.next ?? item.state) === "ready-for-review";
  const [plan, setPlan] = useState<ReviewPlan>();
  const [problem, setProblem] = useState("");
  const [looked, setLooked] = useState(0);
  // What would be sent may change with everything a listing says, such as the end of a review.
  const state = JSON.stringify([item.state, item.next, review?.state, item.error]);
  useEffect(() => {
    let active = true;
    setPlan(undefined);
    if (ready) window.workbench.packages.reviewPlan(folder).then((found) => { if (active) setPlan(found); }, (error: unknown) => { if (active) setProblem(errorMessage(error)); });
    return () => { active = false; };
  }, [folder, ready, state, looked]);
  const run = (action: () => Promise<unknown>) => void action().then(() => setProblem(""), (error: unknown) => { setProblem(errorMessage(error)); setLooked((count) => count + 1); });
  return <div className="settings-stack extension-settings review-page">
    <header><Button onPress={onBack}><ChevronLeftIcon size={14} />Extensions</Button><h3>Review of {title}</h3></header>
    {problem && <p className="agent-error" role="alert">{problem}</p>}
    {review && <Result item={item} review={review} run={run} />}
    {ready && (plan ? <Start key={plan.id} plan={plan} run={run} /> : !problem && <p className="settings-notice">Gathering what would be sent…</p>)}
    {!review && !ready && <p className="settings-row-help">There is no review of this version, and it isn't ready for one.</p>}
  </div>;
}
