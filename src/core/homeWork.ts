import { parseOfferingKey } from "@shared/modelSlots";
import type { CoreServiceOptions, CoreServices } from "./coreServices";
import { createEventSeam } from "./eventSeam";
import type { CoreEventSink } from "./events";
import type { PassSteps, StepRunner } from "./freeze/passSteps";
import type { HomeLate } from "./homeLate";
import { startHomeRunNote } from "./homeRunNote";
import type { HostCapabilities } from "./host";
import { type openHomeInbox, recoverHomeInbox } from "./orchestrator/homeInbox";
import { startHomeJobs } from "./orchestrator/homeJobs";
import type { ModelSlots } from "./routing/modelSlots";
import type { StandIns } from "./standIns";
import type { CardStore } from "./storage/cardStore";
import type { AppDatabase } from "./storage/db";
import type { DecisionStore } from "./storage/decisionStore";
import type { StartReads } from "./storage/startReads";
import { CrewLiveText } from "./tasks/crewTranscript";
import { startHomeCrewRecords } from "./tasks/homeCrewRecords";
import { startHomeTaskProtocol } from "./tasks/homeTaskProtocol";

/**
 * What reads and tells the crew's work: this run's note, the one seam every event passes, the
 * crew's transcripts, the board's facts and the background jobs.
 */
export function startHomeWork({
  host,
  emit,
  options,
  paths,
  standIns,
  policy,
  vault,
  db,
  late,
  ledger,
  recordReader,
  settings,
  repos,
  startReads,
  ticker,
  passSteps,
  step,
  tasks,
  cardStore,
  sharing,
  activity,
  inbox,
  slots,
}: {
  host: HostCapabilities;
  emit: CoreEventSink;
  options: CoreServiceOptions;
  standIns: StandIns;
  db: AppDatabase;
  late: HomeLate;
  ledger: DecisionStore;
  startReads: StartReads;
  passSteps: PassSteps;
  step: StepRunner;
  cardStore: CardStore;
  inbox: ReturnType<typeof openHomeInbox>;
  /** The model slots, made once the quota sensor is (`startHomeRouting`). */
  slots: () => ModelSlots;
} & Pick<
  CoreServices,
  | "paths"
  | "policy"
  | "vault"
  | "recordReader"
  | "settings"
  | "repos"
  | "ticker"
  | "tasks"
  | "sharing"
  | "activity"
>) {
  const { runNote, org, unaskedStop } = startHomeRunNote({
    paths,
    host,
    policy,
    tasks,
    standIns,
    vault,
    options,
    inbox,
    db,
  });
  recoverHomeInbox(inbox, tasks, runNote);
  // The Crewmate tab's transcripts: what each crewmate is writing now, fed from the seam below.
  const crewLive = new CrewLiveText();
  // Every event broadcast passes one seam (eventSeam.ts).
  const eventSeam = createEventSeam({ tasks, activity, sharing, crewLive, emit });
  const broadcastEvent = eventSeam.broadcastEvent;
  const modelLabel = (model: string) => slots().nameOf(parseOfferingKey(model));
  // The record's Activity, timeline and transcripts read what each crewmate did from its kept sessions.
  const crewRecords = startHomeCrewRecords({ paths, vault, tasks, cards: cardStore, modelLabel });
  const { crewmateTranscript, timeline } = crewRecords;
  const {
    taskProtocol,
    late: taskFacts,
    taskReads,
  } = startHomeTaskProtocol({
    tasks,
    paths,
    repos,
    cardStore,
    crewRecords,
    ledger,
    settings,
    recordReader: host.recordProcess ? recordReader : undefined,
    modelLabel,
    step,
    currentStep: () => passSteps.current(),
    readAhead: startReads.board,
    broadcastEvent,
    emit,
  });
  // Background jobs (R2), whose ends reach their owners once those are built below.
  const homeJobs = startHomeJobs({
    db,
    tasks,
    now: ticker.now,
    onChange: () => {
      late.scheduleWorkPresentation("jobs");
      late.awakeBackgroundMoved();
    },
  });
  const { jobs, jobEnds, shellGroups } = homeJobs;
  return {
    runNote,
    org,
    unaskedStop,
    eventSeam,
    broadcastEvent,
    crewRecords,
    crewmateTranscript,
    timeline,
    taskProtocol,
    taskFacts,
    taskReads,
    homeJobs,
    jobs,
    jobEnds,
    shellGroups,
    services: {
      runNote,
      crewLive,
      broadcastEvent,
      activityRun: eventSeam.activityRun,
      timeline,
      taskProtocol,
      jobs,
      shellGroups,
    } satisfies Partial<CoreServices>,
  };
}
