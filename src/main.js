import * as Tone from "tone";
import Soundfont from "soundfont-player";

const USE_RAW_BANDS = true;
const PROFILE_NAME = "Donato";
const MENTAL_COMMAND_THRESHOLD = 0.7;
const COMMAND_THRESHOLD_COUNTER = 10;

let violin;

/** Browsers gate AudioContext on a user gesture; `Tone.start()` may not resolve until then. */
async function initViolin() {
  await Tone.start();
  console.log("Tone started");
  const ac = Tone.getContext().rawContext;
  const instrument = await Soundfont.instrument(ac, "violin", {
    soundfont: "FluidR3_GM",
    format: "mp3",
    notes: ["A4"],
  });
  console.log("Violin instrument loaded");
  violin = instrument;
}

const startAudioBtn = document.getElementById("start-audio");
if (startAudioBtn) {
  startAudioBtn.addEventListener("click", async () => {
    startAudioBtn.disabled = true;
    try {
      await initViolin();
    } catch (err) {
      console.error("Audio / soundfont init failed:", err);
      startAudioBtn.disabled = false;
    }
  });
}

function createEmotivRequest(id, method, params) {
  return {
    id,
    jsonrpc: "2.0",
    method,
    params,
  };
}

function sendCommand(id, method, params) {
  const command = JSON.stringify(createEmotivRequest(id, method, params));
  console.log(`Sending command ${command}`);
  ws.send(command);
}

// Browser WebSocket only supports (url, protocols?). TLS bypass / deflate live on the Vite proxy hop.
function emotivWebSocketUrl() {
  const direct = import.meta.env.VITE_EMOTIV_WS_URL;
  if (direct) return direct;
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}/emotiv`;
}

const ws = new WebSocket(emotivWebSocketUrl());

ws.addEventListener("open", () => {
  authenticate();
});
ws.addEventListener("message", (event) => {
  const data = event.data;
  if (typeof data !== "string") {
    console.error("Unexpected binary WebSocket frame from Cortex");
    return;
  }
  handleMessage(data);
});
ws.addEventListener("error", (event) => {
  handleError(event);
});

let cortexToken;
let sessionId;
let headsetId = import.meta.env.VITE_HEADSET_ID ?? null;
const firstCommandId = headsetId == null ? 1 : 3;
function authenticate() {
  console.log("Authenticating to EMOTIV");
  // To scan for devices and connect use 1 as the ID, otherwise use 3 to connect
  // with a fixed ID
  sendCommand(firstCommandId, "requestAccess", {
    clientId: import.meta.env.VITE_CLIENT_ID,
    clientSecret: import.meta.env.VITE_CLIENT_SECRET,
  });
}

function handleError(error) {
  console.error(`Error: ${JSON.stringify(error)}`);
}

function handleMessage(message) {
  // console.log(`Received message ${message}`);
  const messageObject = JSON.parse(message);
  if (messageObject.error != null) {
    handleError(messageObject);
  } else if (messageObject.id == null) {
    handleSubscriptionData(messageObject);
  } else {
    handleAuthenticationFlow(messageObject);
  }
}

function handleAuthenticationFlow({ result, id }) {
  console.log(`Received response to step ${id}`);
  switch (id) {
    case 1:
      sendCommand(2, "controlDevice", { command: "refresh" });
      break;
    case 2:
      // Waits for scan to be completed
      setTimeout(() => sendCommand(3, "queryHeadsets"), 20_000);
      break;
    case 3:
      headsetId ??= result[0].id;
      sendCommand(4, "controlDevice", {
        command: "connect",
        headset: headsetId,
      });
      break;
    case 4:
      sendCommand(5, "authorize", {
        clientId: import.meta.env.VITE_CLIENT_ID,
        clientSecret: import.meta.env.VITE_CLIENT_SECRET,
      });
      break;
    case 5:
      cortexToken = result.cortexToken;
      sendCommand(6, "createSession", {
        cortexToken: cortexToken,
        status: firstCommandId === 1 ? "active" : "open",
        headset: headsetId,
      });
      break;
    case 6:
      sessionId = result.id;
      sendCommand(7, "setupProfile", {
        cortexToken: cortexToken,
        status: "load",
        profile: PROFILE_NAME,
        headset: headsetId,
      });
      break;
    case 7:
      sendCommand(8, "subscribe", {
        cortexToken: cortexToken,
        session: sessionId,
        streams: ["eq", USE_RAW_BANDS ? "pow" : "com"],
      });
      break;
  }
}

function handleSubscriptionData(data) {
  if (data.pow != null) {
    handleBandPower(data);
  } else if (data.com != null) {
    handleMentalCommand(data);
  } else if (data.eq != null) {
    handleEegQuality(data);
  } else {
    console.error(`Received unknown message ${JSON.stringify(data)}`);
  }
}

function handleBandPower({ pow }) {
  // console.log(`Received band power data ${JSON.stringify(pow)}`);
  const [
    af3Theta,
    af3Alpha,
    af3BetaL,
    af3BetaH,
    af3Gamma,
    t7Theta,
    t7Alpha,
    t7BetaL,
    t7BetaH,
    t7Gamma,
    pzTheta,
    pzAlpha,
    pzBetaL,
    pzBetaH,
    pzGamma,
    t8Theta,
    t8Alpha,
    t8BetaL,
    t8BetaH,
    t8Gamma,
    af4Theta,
    af4Alpha,
    af4BetaL,
    af4BetaH,
    af4Gamma,
  ] = pow;
  const avgAlpha = average([af3Alpha, t7Alpha, t8Alpha]);
  const avgBetaL = average([af3BetaL, t7BetaL, t8BetaL]);
  const avgBetaH = average([af3BetaH, t7BetaH, t8BetaH]);
  const avgGamma = average([af3Gamma, t7Gamma, t8Gamma]);
  const avgTheta = average([af3Theta, t7Theta, t8Theta]);
  console.log({ avgAlpha, avgBetaL, avgBetaH, avgGamma, avgTheta });
  if (avgAlpha > 3 && avgTheta > 4) {
    commandThresholdCounter++;
  } else {
    commandThresholdCounter = 0;
  }
  checkCommandThresholdCounter();
}

function average(values) {
  return values.reduce((p, c) => p + c, 0) / values.length;
}

function handleMentalCommand({ com }) {
  console.log(`Received mental command data ${JSON.stringify(com)}`);
  const [command, power] = com;
  if (command === "pull") {
    console.log(`Pushing with power ${power} for ${commandThresholdCounter}`);
    if (power > MENTAL_COMMAND_THRESHOLD) {
      commandThresholdCounter++;
      checkCommandThresholdCounter();
    }
  }
}

let commandThresholdCounter = 0;
let commandReleaseCounter = 0;
function checkCommandThresholdCounter() {
  if (commandThresholdCounter > COMMAND_THRESHOLD_COUNTER) {
    commandThresholdCounter = 0;
    commandReleaseCounter = 0;
    violin.play("A4");
  } else {
    commandReleaseCounter++;
    if (commandReleaseCounter > COMMAND_THRESHOLD_COUNTER) {
      commandReleaseCounter = 0;
      violin.stop();
    }
  }
}

function handleEegQuality({ eq }) {
  const [batteryPercent, overall, sampleRateQuality, AF3, T7, Pz, T8, AF4] = eq;
  const averageUsedSensorQuality = average([AF3, T7, T8]);
  if (averageUsedSensorQuality < 2) {
    console.error(
      `Poor eeg quality (${averageUsedSensorQuality}), disabling output`,
    );
    commandThresholdCounter = 0;
  }
}

function throttle(mainFunction) {
  let timer = null;
  return (...args) => {
    if (timer === null) {
      mainFunction(...args);
      timer = setTimeout(() => {
        timer = null;
      }, 20000);
    }
  };
}
// const playToneThrottled = throttle(playTone);
