import { resolve } from "node:path";
import { readContentEpisode, validateContent, words } from "./contracts.js";
import { doctor } from "./doctor.js";
import type { FakeScenario } from "./media/model.js";
import { MediaStore } from "./media/store.js";
import { voiceLabel } from "./media/voice-reference.js";
import {
  advanceMediaJob,
  mediaDatabase,
  planMediaEpisode,
  productionSettings,
  providerForJob,
  rebuildMediaPackage,
} from "./media/worker.js";
import { prepareContentEpisode } from "./pipeline.js";
import { startPreviewServer } from "./serve.js";

const [command = "help", ...args] = process.argv.slice(2);

try {
  if (command === "voice-clone-setup" && !args.length) {
    console.log(await (await import("./media/qwen.js")).setupQwenVoice());
  } else if (command === "voice-clone-status" && !args.length) {
    console.log(JSON.stringify(await (await import("./media/qwen.js")).qwenStatus(), null, 2));
  } else if (command === "voice-profile-list" && !args.length) {
    console.log(
      JSON.stringify(
        await (await import("./media/voice-profiles.js")).listVoiceProfiles(),
        null,
        2,
      ),
    );
  } else if (command === "voice-profile-add" && args.length === 2 && args[0] && args[1]) {
    const { readFile } = await import("node:fs/promises");
    const { createVoiceProfile } = await import("./media/voice-profiles.js");
    console.log(
      JSON.stringify(
        await createVoiceProfile(
          await readFile(resolve(args[0])),
          JSON.parse(await readFile(resolve(args[1]), "utf8")),
        ),
        null,
        2,
      ),
    );
  } else if (
    ["voice-profile-audition", "voice-profile-accept", "voice-profile-delete"].includes(command) &&
    args.length === 1
  ) {
    const { listVoiceProfiles, deleteVoiceProfile, profileDirectory } = await import(
      "./media/voice-profiles.js"
    );
    const { auditionClonedVoice, acceptClonedVoice } = await import("./media/qwen.js");
    const voice = (await listVoiceProfiles()).find(
      (profile) => profile.voice.profileId === args[0],
    )?.voice;
    if (!voice) throw new Error("Choose a profile ID from voice-profile-list.");
    if (command === "voice-profile-delete") await deleteVoiceProfile(voice);
    else if (command === "voice-profile-accept") await acceptClonedVoice(voice);
    else {
      await auditionClonedVoice(voice);
      console.log(`Listen: ${resolve(await profileDirectory(voice), "audition.wav")}`);
    }
    console.log("Voice profile action completed locally.");
  } else if (
    command === "produce" &&
    args.length >= 1 &&
    args.length <= 2 &&
    args[0] &&
    (!args[1] || args[1] === "--serve")
  ) {
    const { produce } = await import("./production.js");
    const report = await produce(args[0], { progress: (message) => console.log(message) });
    console.log(`Production: ${report.stage}`);
    console.log(`Report: ${resolve(report.directory, "production.json")}`);
    if (report.mediaJobId) console.log(`Media job: ${report.mediaJobId}`);
    if (report.narrationDirectory)
      console.log(`Narration: ${resolve(report.narrationDirectory, "review.html")}`);
    if (report.videoDirectory) console.log(`Video: ${resolve(report.videoDirectory, "short.mp4")}`);
    if (report.libraryDirectory)
      console.log(`Studio: ${resolve(report.libraryDirectory, "review.html")}`);
    if (report.issue) {
      console.error(report.issue.message);
      console.error(`Next: ${report.issue.nextAction}`);
      process.exitCode = 1;
    }
    if (report.stage === "READY" && report.libraryDirectory) {
      console.log(`Serve: npm run shorts -- serve ${report.libraryDirectory}`);
      if (args[1] === "--serve") {
        try {
          const { url } = await startPreviewServer(report.libraryDirectory, 0);
          console.log(`Review: ${url}`);
          console.log("Serving the completed studio locally. Stop with Ctrl+C.");
        } catch (error) {
          console.error(
            `Production remains READY; local serving failed: ${(error as Error).message}`,
          );
          process.exitCode = 1;
        }
      }
    }
  } else if (command === "production-status" && args.length === 1 && args[0]) {
    const { latestProduction } = await import("./production.js");
    const report = await latestProduction(args[0]);
    console.log(
      report ? JSON.stringify(report, null, 2) : "No saved production attempt for this draft.",
    );
  } else if (command === "jobs" && args.length <= 1) {
    const { listMediaJobs } = await import("./media/status.js");
    const jobs = await listMediaJobs(args[0]);
    if (!jobs.length)
      console.log("No saved media jobs. Start with: npm run shorts -- narrate CAP-01");
    for (const job of jobs) {
      console.log(`\n${job.selector} · ${job.phase} · ${job.voices.join(" + ")}`);
      console.log(`${job.id} · ${job.updatedAt}`);
      console.log(
        `${job.style} · ${job.provider} · ${job.billedCents === null ? "cost pending" : `$${(job.billedCents / 100).toFixed(2)} recorded`}`,
      );
      if (!job.scriptMatches) console.log("Saved script differs from the current draft.");
      if (job.generatorFingerprint === "legacy-unrecorded")
        console.log("Earlier recording: synthesis-code fingerprint was not recorded.");
      if (job.retryOf) console.log(`Recovery of: ${job.retryOf}`);
      if (job.provider !== "fake" && !job.settingsMatch)
        console.log("Saved voice settings differ from the current selection.");
      if (job.error) console.log(`Issue: ${job.error}`);
      if (job.outputDirectory)
        console.log(`Review: ${resolve(job.outputDirectory, "review.html")}`);
      console.log(`Next: ${job.nextAction}`);
    }
    console.log(
      "\nSaved states describe prior work; render validates the actual files and timing.",
    );
  } else if (command === "render" && args.length === 1 && args[0]) {
    const { renderVideo } = await import("./video/export.js");
    const result = await renderVideo(args[0], { progress: (message) => console.log(message) });
    console.log(`Video: ${resolve(result.directory, "short.mp4")}`);
    console.log(`Review: ${resolve(result.directory, "review.html")}`);
  } else if (command === "script-import" && args.length === 1 && args[0]) {
    const { importScript } = await import("./script-import.js");
    const result = await importScript(args[0]);
    console.log(`Imported script: ${result.selector}`);
    console.log(`File: ${result.file}`);
    console.log(`Next: npm run shorts -- produce ${result.selector} --serve`);
  } else if (command === "styles" && !args.length) {
    const { presentationFormats, toneLabels, humorLabels } = await import("./presentation.js");
    console.log(`Tones: ${Object.values(toneLabels).join(", ")}`);
    console.log(`Humor: ${Object.values(humorLabels).join(", ")}`);
    for (const format of presentationFormats)
      console.log(`${format.id.padEnd(12)} ${format.name}: ${format.description}`);
    console.log(
      "Prepared scripts: CAP-01 (professional), CAP-01@casual, CAP-01@casual-v2, CAP-01@comic, CAP-01@duo, CAP-01@countdown, CAP-02@quiz, NEWS-02@duo, NEWS-02@myth-fact.",
    );
  } else if (command === "voices" && args.length <= 1) {
    const { kokoroVoices } = await import("./media/voices.js");
    const { installedKokoroVoices } = await import("./media/voice-audition.js");
    const { effectiveNarrators } = await import("./media/voice-selection.js");
    const settings = await productionSettings();
    const installed = await installedKokoroVoices();
    if (args[0]) {
      const assignment = effectiveNarrators(await readContentEpisode(args[0]), settings);
      console.log(
        `${assignment.selector}: ${assignment.source === "default" ? "uses the default narrator" : "uses explicit presentation speakers; the default does not override them"}.`,
      );
      for (const speaker of assignment.speakers)
        console.log(
          `  ${speaker.name}: ${voiceLabel(speaker.voice)}${typeof speaker.voice === "string" && installed.includes(speaker.voice) ? " · installed" : " · setup needed"}`,
        );
      console.log(`Change assignments in ${assignment.configurationFile}.\n`);
    }
    for (const voice of kokoroVoices) {
      const selected =
        settings.localPreview.engine === "kokoro" && settings.localPreview.voice === voice.id;
      console.log(
        `${voice.id.padEnd(13)} ${voice.name.padEnd(9)} ${voice.accent} · ${voice.gender}${selected ? " · selected" : ""}${installed.includes(voice.id) ? " · installed" : " · setup needed"}`,
      );
    }
    console.log(
      "Listen: npm run shorts -- voice-audition af_heart am_michael\nInstall another profile: npm run shorts -- voice-setup af_bella\nListen first: npm run shorts -- voice-audition af_bella\nChoose the default: npm run shorts -- voice-select af_bella\nCreate a new recording: npm run shorts -- produce CAP-01 --serve\nPrepared variants keep their explicit speaker assignments. Run voices SELECTOR to inspect them.",
    );
  } else if (command === "voice-select" && args.length === 1 && args[0]) {
    const { selectNarrator } = await import("./media/voice-selection.js");
    const { selected } = await selectNarrator(args[0]);
    console.log(
      `Default Kokoro narrator: ${selected}. Prepared presentation speakers and saved recordings retain their voices.`,
    );
    console.log(
      `If needed, install: npm run shorts -- voice-setup ${selected}\nListen: npm run shorts -- voice-audition ${selected}\nProduce: npm run shorts -- produce CAP-01 --serve`,
    );
  } else if (command === "voice-audition" && args.length <= 3) {
    const { buildAuditionPage, createVoiceAudition } = await import("./media/voice-audition.js");
    const { kokoroVoice } = await import("./media/voices.js");
    const settings = await productionSettings();
    const ids = [...new Set(args.length ? args : [settings.localPreview.voice])];
    ids.forEach(kokoroVoice);
    const samples = [];
    for (const id of ids) {
      console.log(`Preparing ${id} voice sample…`);
      const { sample, reused } = await createVoiceAudition(id, settings);
      samples.push(sample);
      console.log(
        `${reused ? "Reused verified sample" : "Recorded sample"}: ${id} · ${sample.durationSeconds.toFixed(1)} seconds`,
      );
    }
    const directory = await buildAuditionPage(samples, settings.localPreview.voice);
    console.log(
      `Voice samples: ${resolve(directory, "review.html")}\nServe: npm run shorts -- serve ${directory}\nDefault voice unchanged. Rebuild the library to include these samples in the studio.`,
    );
  } else if (command === "voice-setup" && args.length <= 2) {
    const { setupNeuralVoice } = await import("./media/neural.js");
    console.log(
      "Setting up the optional local neural voice. The first setup downloads its model and dependencies.",
    );
    console.log(await setupNeuralVoice(args));
  } else if (command === "library-package" && args.length === 1 && args[0]) {
    const { packageLibrary } = await import("./library-package.js");
    const result = await packageLibrary(args[0]);
    console.log(`Studio download: ${resolve(result.directory, "studio.zip")}`);
    console.log(`Download page: ${resolve(result.directory, "review.html")}`);
    console.log(`Serve: npm run shorts -- serve ${result.directory}`);
    console.log(
      "Saved studio packaged without regeneration. News source-review dates remain unchanged; recheck official sources before sharing current news.",
    );
  } else if (
    command === "library" &&
    (args.length === 0 || (args.length === 1 && args[0] === "--stock-only"))
  ) {
    const { buildLibrary } = await import("./library.js");
    const result = await buildLibrary({ stockOnly: args.includes("--stock-only") });
    console.log(`Library: ${resolve(result.directory, "review.html")}`);
    console.log(`Serve: npm run shorts -- serve ${result.directory}`);
  } else if (command === "serve" && args.length <= 1) {
    let directory = args[0];
    if (!directory) {
      const { readdir, stat } = await import("node:fs/promises");
      const { projectRoot } = await import("./paths.js");
      const artifactsDir = resolve(projectRoot, "artifacts");
      try {
        const entries = await readdir(artifactsDir, { withFileTypes: true });
        const libraries = entries
          .filter(
            (e) =>
              e.isDirectory() &&
              /^library-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(e.name),
          )
          .map((e) => resolve(artifactsDir, e.name));
        if (libraries.length) {
          const stats = await Promise.all(libraries.map(async (p) => ({ p, s: await stat(p) })));
          stats.sort((a, b) => b.s.mtimeMs - a.s.mtimeMs);
          directory = stats[0]?.p;
        }
      } catch {}
      if (!directory) {
        const { buildLibrary } = await import("./library.js");
        const built = await buildLibrary();
        directory = built.directory;
      }
    }
    const { networkInterfaces } = await import("node:os");
    const nets = networkInterfaces();
    let lanIp = "127.0.0.1";
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] ?? []) {
        if (net.family === "IPv4" && !net.internal) {
          lanIp = net.address;
          break;
        }
      }
    }
    const host = process.env.HOST ?? "127.0.0.1";
    const { server } = await startPreviewServer(directory, 4173, host);
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 4173;
    console.log(`Local:   http://localhost:${port}/review.html`);
    console.log(`Network: http://${lanIp}:${port}/review.html`);
    console.log("Serving this artifact on this computer and your local network. Stop with Ctrl+C.");
  } else if (command === "avatar-setup" && !args.length) {
    const { setupFaceLandmarker } = await import("./media/face-assets.js");
    console.log(`Local face model ready: ${await setupFaceLandmarker()}`);
  } else if (command === "talking-head-setup" && !args.length) {
    const { setupTalkingHead } = await import("./media/talking-head.js");
    console.log(await setupTalkingHead(console.log));
  } else if (command === "portrait-status" && !args.length) {
    const { talkingHeadRuntime } = await import("./media/talking-head.js");
    console.log(JSON.stringify(await talkingHeadRuntime(), null, 2));
  } else if (
    command === "portrait-render" &&
    args.length >= 2 &&
    args.length <= 3 &&
    args[0] &&
    args[1]
  ) {
    const { renderPortraitNarration } = await import("./media/portrait.js");
    const style = args[2] ?? "conversational";
    if (style !== "calm" && style !== "conversational" && style !== "expressive")
      throw new Error("Portrait style must be calm, conversational, or expressive");
    console.log(
      (await renderPortraitNarration(args[0], args[1], { style, intensity: 0.7 }, console.log))
        .videoPath,
    );
  } else if (command === "doctor" && !args.length) {
    if (!(await doctor())) process.exitCode = 1;
  } else if (command === "validate" && args.length <= 1) {
    if (args[0]) {
      const episode = await readContentEpisode(args[0]);
      console.log(
        `Valid: ${episode.id}; ${words(episode.scenes.map((scene) => scene.narration).join(" "))} spoken words; ${episode.targetDurationSeconds}s planned.`,
      );
    } else {
      const { topics, newsTopics, episodes, variants } = await validateContent();
      console.log(
        `Valid: ${topics.length} tutorial topics, ${newsTopics.length} news topics, ${episodes.length} episodes, and ${variants.length} presentation variants. Timing remains provisional until audio is measured.`,
      );
    }
  } else if ((command === "verify" || command === "preview") && args.length === 1 && args[0]) {
    await validateContent();
    const episode = await readContentEpisode(args[0]);
    const result = await prepareContentEpisode(episode, { preview: command === "preview" });
    console.log(
      `PASS ${episode.id}: ${"checks" in result.evidence ? `${result.evidence.checks.length} live checks` : `${result.evidence.claimReviews.length} dated source reviews; editorial approval pending`}; ${result.manifest.stage}.`,
    );
    console.log(`Run: ${result.directory}`);
    if (command === "preview") console.log(`Review: ${resolve(result.directory, "review.html")}`);
  } else if (
    (command === "narrate" || command === "media-simulate") &&
    args.length >= 1 &&
    args.length <= 2 &&
    args[0]
  ) {
    const scenario = args[1] ?? "success";
    if (
      !["success", "lost-submit", "unknown-submit", "poll-timeout", "failure"].includes(scenario) ||
      (command === "narrate" && args.length !== 1)
    )
      throw new Error("Invalid media scenario or arguments");
    let job = await planMediaEpisode(
      args[0],
      command === "narrate" ? "local" : "fake",
      scenario as FakeScenario,
    );
    console.log(`Media job: ${job.id}`);
    const store = await MediaStore.open(mediaDatabase);
    try {
      const provider = providerForJob(store, job);
      for (let step = 0; step < 200; step++) {
        job = await advanceMediaJob(store, job.id, provider);
        console.log(`${job.phase}${job.progress ? `: ${job.progress}` : ""}`);
        if (
          [
            "SUCCEEDED",
            "SIMULATED",
            "FAILED",
            "SUBMISSION_UNKNOWN",
            "POLL_TIMEOUT",
            "PACKAGE_FAILED",
          ].includes(job.phase)
        )
          break;
      }
      if (job.outputDirectory)
        console.log(`Review: ${resolve(job.outputDirectory, "review.html")}`);
      if (job.error) {
        console.error(job.error);
        process.exitCode = 1;
      }
      console.log(
        "No avatar provider was called. Local and simulated generation do not spend money.",
      );
    } finally {
      store.close();
    }
  } else if (
    (command === "media-status" || command === "media-step" || command === "media-package") &&
    args.length === 1 &&
    args[0]
  ) {
    const store = await MediaStore.open(mediaDatabase);
    try {
      const saved = store.get(args[0]);
      const job =
        command === "media-package"
          ? await rebuildMediaPackage(store, saved.id)
          : command === "media-step"
            ? await advanceMediaJob(store, saved.id, providerForJob(store, saved))
            : saved;
      console.log(
        JSON.stringify(
          {
            id: job.id,
            phase: job.phase,
            progress: job.progress,
            provider: job.request.provider,
            quoteCents: job.quoteCents,
            billedCents: job.billedCents,
            error: job.error,
            outputDirectory: job.outputDirectory,
          },
          null,
          2,
        ),
      );
      if (job.error) process.exitCode = 1;
    } finally {
      store.close();
    }
  } else if (command === "mac-setup") {
    const { runMacSetup } = await import("./mac-setup.js");
    await runMacSetup({
      skipHeavyModels: args.includes("--skip-heavy-models"),
    });
  } else if (command === "firebase-export" && args.length <= 1) {
    const { exportStudioForFirebase } = await import("./firebase/export-studio.js");
    const result = await exportStudioForFirebase(args[0] ? { outputDirectory: args[0] } : {});
    console.log(`Firebase Studio exported: ${result.outputDirectory}`);
    console.log(`Source library: ${result.sourceLibraryDirectory}`);
    console.log(`HTML files patched: ${result.patchedHtmlFiles.length}`);
    console.log(`Custom avatars bundled: ${result.bundledAvatars.length}`);
    console.log(`Face detector bundled: ${result.faceAssetsBundled}`);
    console.log("\nDeploy to Firebase Hosting:");
    console.log("  npx firebase deploy --only hosting");
  } else if (command === "firebase-worker") {
    const { startFirebaseWorkerDaemon } = await import("./firebase/worker.js");
    const workerIdIndex = args.indexOf("--worker-id");
    const customWorkerId = workerIdIndex !== -1 ? args[workerIdIndex + 1] : undefined;
    const pollIndex = args.indexOf("--poll-ms");
    const pollIntervalMs = pollIndex !== -1 ? Number(args[pollIndex + 1]) : 3000;
    const { stop } = await startFirebaseWorkerDaemon({
      ...(customWorkerId
        ? {
            workerIdentity: (await import("./firebase/config.js")).resolveWorkerIdentity(
              customWorkerId,
            ),
          }
        : {}),
      pollIntervalMs,
    });
    process.on("SIGINT", () => {
      console.log("\nStopping Firebase worker...");
      void stop().then(() => process.exit(0));
    });
    process.on("SIGTERM", () => {
      void stop().then(() => process.exit(0));
    });
    console.log("Firebase worker running. Press Ctrl+C to stop.");
  } else if (command === "firebase-sync") {
    const { syncStudioWithFirebase } = await import("./firebase/worker.js");
    console.log("Syncing local studio state with Firebase Cloud...");
    const report = await syncStudioWithFirebase();
    console.log(
      `Avatars:   pulled ${report.pulledAvatars.length}, pushed ${report.pushedAvatars.length}`,
    );
    console.log(
      `Variants:  pulled ${report.pulledVariants.length}, pushed ${report.pushedVariants.length}`,
    );
    console.log(
      `Workflows: pulled ${report.pulledWorkflows.length}, pushed ${report.pushedWorkflows.length}`,
    );
    console.log("Sync complete.");
  } else if (command === "news-discover") {
    const { fetchTopSapStories } = await import("./news/fetcher.js");
    const limit = args[0] ? Number.parseInt(args[0], 10) : 8;
    console.log(`Scanning live official stories from news.sap.com (top ${limit})...\n`);
    const stories = await fetchTopSapStories({ limit });
    if (!stories.length) {
      console.log("No stories found matching criteria.");
    } else {
      stories.forEach((story, idx) => {
        console.log(`[${idx + 1}] ${story.title}`);
        console.log(`    Date:     ${story.publishedIso} | Score: ${story.relevanceScore}`);
        console.log(`    Tags:     ${story.categories.slice(0, 4).join(", ")}`);
        console.log(`    Angle:    ${story.angleSuggestion}`);
        console.log(`    Source:   ${story.link}\n`);
      });
      console.log(`To create a short script draft from any story:`);
      console.log(`  npm run shorts -- news-create 1`);
      console.log(`  npm run shorts -- news-create <STORY_URL>\n`);
    }
  } else if (command === "news-create" && args.length >= 1 && args[0]) {
    const { fetchTopSapStories } = await import("./news/fetcher.js");
    const { createNewsEpisodeFromUrl } = await import("./news/generator.js");
    const promote = args.includes("--promote");
    let targetUrl = args[0];
    if (/^\d+$/u.test(args[0])) {
      const idx = Number.parseInt(args[0], 10) - 1;
      const stories = await fetchTopSapStories({ limit: Math.max(idx + 1, 10) });
      if (!stories[idx]) throw new Error(`Story index ${args[0]} not found (1-${stories.length})`);
      targetUrl = stories[idx].link;
      console.log(`Selected story #${args[0]}: ${stories[idx].title}`);
    }
    console.log(`Generating verified Short script from: ${targetUrl}...`);
    const result = await createNewsEpisodeFromUrl(targetUrl, { promote });
    console.log(`\nCreated Short Draft: ${result.episode.id} - "${result.episode.title}"`);
    console.log(
      `Target Duration:     ${result.episode.targetDurationSeconds} seconds (${result.episode.scenes.length} scenes)`,
    );
    console.log(
      `Hook Scene:          "${result.episode.scenes[0]?.narration ?? ""}" (overlay: "${result.episode.scenes[0]?.overlay ?? ""}")`,
    );
    console.log(`File:                ${result.path}`);
    if (result.episode.publication?.text) {
      console.log(`\n--- Companion LinkedIn Post Draft ---`);
      console.log(result.episode.publication.text);
      console.log(`------------------------------------\n`);
    }
    console.log(`Next steps:`);
    console.log(`  Preview storyboard: npm run shorts -- preview ${result.episode.id}`);
    if (!promote) {
      console.log(`  Promote to backlog: npm run shorts -- news-promote ${result.episode.id}`);
    }
    console.log(`  Produce full video: npm run shorts -- produce ${result.episode.id} --serve\n`);
  } else if (command === "news-promote" && args.length === 1 && args[0]) {
    const { promoteNewsDraft } = await import("./news/generator.js");
    const result = await promoteNewsDraft(args[0]);
    console.log(`\nPromoted ${result.episode.id} to content/episodes/`);
    console.log(`Backlog updated: content/news/backlog.json (status: draft-ready)`);
    console.log(`File: ${result.path}`);
    console.log(`\nNext steps:`);
    console.log(`  Produce full video: npm run shorts -- produce ${result.episode.id} --serve\n`);
  } else if (command === "help" && !args.length) {
    console.log(
      "SAP Developer Shorts\n\n  voice-clone-setup              Install local Qwen cloning and alignment\n  voice-clone-status             Check local Qwen runtime\n  voice-profile-list             List private voice profiles\n  voice-profile-add AUDIO JSON   Enroll audio with transcript and consent\n  voice-profile-audition ID      Generate an enrollment audition\n  voice-profile-accept ID        Accept the audition after listening\n  voice-profile-delete ID        Delete a private voice profile\n  doctor                         Check local prerequisites\n  mac-setup [--skip-heavy-models] One-command setup on any Mac (prereqs, models, studio)\n  produce EPISODE_ID [--serve]    Create/resume narration, MP4, and studio\n  production-status EPISODE_ID    Read the latest saved production report\n  library                        Build the shared episode review hub\n  news-discover [LIMIT]          Scan live official SAP news & rank story ideas\n  news-create STORY [--promote]  Create a verified short script draft from news\n  news-promote DRAFT_ID          Promote a staged draft to active episodes\n  library-package LIBRARY_DIR    Save a verified studio as one portable ZIP\n  serve ARTIFACT_DIRECTORY       Open a local player server on port 4173\n  firebase-export [OUTPUT_DIR]   Export studio to dist/studio with Cloud CSP & bridge\n  firebase-worker                Run local Mac render worker daemon for Firebase UI\n  firebase-sync                  Bi-directionally sync local drafts, avatars & workflow\n  validate [EPISODE_ID]           Validate content\n  verify EPISODE_ID               Verify a demo or dated news source review\n  preview EPISODE_ID              Create a silent storyboard\n  render EPISODE_ID              Export a verified vertical MP4 from saved narration\n  styles                         Browse presentation formats and tones\n  script-import JSON_FILE         Import a revised script as a new delivery version\n  voices [EPISODE_ID]             List voices and explain speaker assignments\n  avatar-setup                   Download the verified local face landmark model\n  talking-head-setup             Install and verify local portrait models\n  portrait-status                Check the local portrait renderer\n  portrait-render IMAGE AUDIO [STYLE] Render picture + audio locally\n  voice-setup [VOICE_ID...]        Install selected/additional local voices\n  voice-audition [VOICE_ID...]     Listen to up to three identical voice samples\n  voice-select VOICE_ID            Choose the default Kokoro narrator\n  narrate EPISODE_ID              Create/resume a free local voice preview\n  media-simulate EPISODE_ID [mode] Test media job recovery\n  jobs [EPISODE_ID]               Find saved jobs and recovery actions\n  media-status JOB_ID             Read saved media state\n  media-package JOB_ID            Rebuild from saved narration without submitting\n  media-step JOB_ID               Advance a saved job once\n\nSimulation modes: success, lost-submit, unknown-submit, poll-timeout, failure\nPortrait generation runs locally. Publishing is not implemented.",
    );
  } else {
    throw new Error("Unknown command or arguments. Run npm run shorts -- help.");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Unknown failure");
  process.exitCode = 1;
}
