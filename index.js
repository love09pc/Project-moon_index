// .env 파일의 DISCORD_TOKEN 또는 TOKEN 사용 설정
require("dotenv").config({ quiet: true });

const { Client, GatewayIntentBits } = require("discord.js");

const fs = require("fs");

const discordToken = process.env.DISCORD_TOKEN || process.env.TOKEN;
const openRouterApiKey = process.env.OPENROUTER_API_KEY?.trim();
const openRouterModel =
  process.env.OPENROUTER_MODEL?.trim() || "dots-studio/dots-3-note-preview:free";
const DAY_MS = 86400000;
const MINUTE_MS = 60000;
const MIN_COMPLETE_DELAY_MS = 5000;

const proofTypes = ["timer", "question", "quiz", "creative", "checkpoint", "photo"];

const proofLabels = {
  timer: "타이머형",
  question: "질문 추궁형",
  quiz: "퀴즈형",
  creative: "창작물 제출형",
  checkpoint: "연속 체크포인트형",
  photo: "사진 인증형",
};

function getDiscordToken() {
  const token = discordToken?.trim();

  if (!token) {
    console.error(
      "Discord bot token missing. Set DISCORD_TOKEN or TOKEN in Railway Variables."
    );
    process.exit(1);
  }

  return token;
}

const client = new Client({
  // 봇 권한 설정 (채팅 내용 읽기 등)
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

// JSON 파일 읽기 (실패 시 빈 객체 반환)
function loadJSON(path) {
  try {
    const data = fs.readFileSync(path, "utf8");
    return JSON.parse(data);
  } catch (err) {
    console.log(`${path} 로드 실패`);
    return {};
  }
}

// JSON 파일 저장
function saveJSON(path, data) {
  try {
    fs.writeFileSync(path, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error(`${path} 저장 실패`, err);
  }
}

let users = loadJSON("./users.json");
let missions = loadJSON("./missions.json");

function getMissionProofType(mission) {
  if (!mission || typeof mission.id !== "number") return "question";
  return proofTypes[(mission.id - 1) % proofTypes.length];
}

function getMinimumMinutes(mission) {
  const text = mission.text || "";
  const minuteMatch = text.match(/(\d+)분간/);
  const secondMatch = text.match(/(\d+)초간/);

  if (minuteMatch) return Number(minuteMatch[1]);
  if (secondMatch) return Math.max(1, Math.ceil(Number(secondMatch[1]) / 60));

  return 2 + (mission.id % 4);
}

function buildQuestion(mission) {
  const questions = [
    "이 지령을 수행하면서 가장 먼저 확인한 장면을 한 문장으로 답하라.",
    "수행 중 예상과 달랐던 점을 한 가지 답하라.",
    "지령을 끝냈다고 판단한 기준을 답하라.",
    "수행 중 가장 또렷하게 기억나는 감각이나 생각을 답하라.",
  ];

  return questions[mission.id % questions.length];
}

function buildQuizQuestion(mission) {
  const text = mission.text || "";

  if (/뉴턴|만유인력/.test(text)) {
    return "만유인력 법칙을 한 문장으로 설명하라.";
  }

  if (/시간 복잡도/.test(text)) {
    return "시간 복잡도가 무엇인지 한 문장으로 설명하라.";
  }

  if (/에라토스테네스/.test(text)) {
    return "에라토스테네스의 체가 무엇을 찾는 방법인지 답하라.";
  }

  if (/일본어/.test(text)) {
    return "외운 일본어 단어 3가지를 적어라.";
  }

  if (/모스부호/.test(text)) {
    return "모스부호에서 점과 선이 어떤 식으로 쓰이는지 설명하라.";
  }

  return "이 지령의 핵심을 네 말로 한 문장 이상 설명하라.";
}

function buildProof(mission) {
  const type = getMissionProofType(mission);
  const proof = {
    type,
    label: proofLabels[type],
  };

  if (type === "timer") {
    proof.minMinutes = getMinimumMinutes(mission);
  }

  if (type === "question") {
    proof.question = buildQuestion(mission);
    proof.pending = false;
  }

  if (type === "quiz") {
    proof.question = buildQuizQuestion(mission);
    proof.minLength = 8;
  }

  if (type === "creative") {
    proof.prompt = "지령의 결과물을 12자 이상으로 남겨라.";
    proof.minLength = 12;
  }

  if (type === "checkpoint") {
    proof.requiredLogs = 2;
    proof.minMinutesBetweenLogs = 1;
    proof.logs = [];
  }

  return proof;
}

function getProofInstruction(proof) {
  switch (proof.type) {
    case "timer":
      return `최소 ${proof.minMinutes}분이 지난 뒤 !완료`;
    case "question":
      return "!완료 입력 후 봇의 질문에 !답변 내용";
    case "quiz":
      return `!완료 답변내용\n질문: ${proof.question}`;
    case "creative":
      return `!완료 결과물\n${proof.prompt}`;
    case "checkpoint":
      return `!기록 내용 을 ${proof.requiredLogs}회 남긴 뒤 !완료`;
    case "photo":
      return "사진을 첨부하고 !완료";
    default:
      return "!완료";
  }
}

function getMissionProof(user) {
  if (!user.currentMission.proof) {
    user.currentMission.proof = buildProof(user.currentMission);
  }

  if (
    user.currentMission.proof.type === "checkpoint" &&
    !Array.isArray(user.currentMission.proof.logs)
  ) {
    user.currentMission.proof.logs = [];
  }

  return user.currentMission.proof;
}

function hasImageAttachment(message) {
  return [...message.attachments.values()].some((attachment) => {
    const name = attachment.name || attachment.url || "";
    return (
      attachment.contentType?.startsWith("image/") ||
      /\.(png|jpe?g|gif|webp)$/i.test(name)
    );
  });
}

function getProofText(message, command) {
  return message.content.slice(command.length).trim();
}

function hasMeaningfulText(text, minLength) {
  return text.replace(/\s/g, "").length >= minLength;
}

function isMissionExpired(user) {
  const deadline = user.currentMission.deadline ?? Infinity;
  const elapsed = (Date.now() - user.currentMission.startTime) / DAY_MS;
  return elapsed > deadline;
}

function completeMission(user, message, detail = "") {
  user.completed += 1;
  user.currentMission = null;

  if (user.karma > 0) {
    user.karma -= 1;
  }

  saveJSON("./users.json", users);

  const detailText = detail ? `\n${detail}` : "";
  message.reply(`${message.author}\n**[지령 수행]**${detailText}`);
}

function buildHelpMessage() {
  return [
    "**[Project Moon 지령 봇 도움말]**",
    "",
    "**기본 명령어**",
    "`!가입` - 수행자로 등록",
    "`!내정보` - 등급, 완료 수, karma 확인",
    "`!지령` - 새 지령 받기",
    "`!현재 지령` - 진행 중인 지령 확인",
    "`!포기` - 현재 지령 포기",
    "",
    "**완료 명령어**",
    "`!완료` - 현재 지령 완료 시도",
    "`!완료 내용` - 답변이나 결과물이 필요할 때 제출",
    "`!답변 내용` - 봇이 질문했을 때 답변",
    "`!기록 내용` - 기록이 필요할 때 남기기",
  ].join("\n");
}

function parseJsonObject(text) {
  if (!text) return null;

  const cleaned = text.replace(/```json|```/g, "").trim();
  const match = cleaned.match(/\{[\s\S]*\}/);

  try {
    return JSON.parse(match ? match[0] : cleaned);
  } catch (err) {
    return null;
  }
}

function getOpenAiStyleContent(data) {
  return data?.choices?.[0]?.message?.content?.trim() || null;
}

async function postJson(url, headers, body, providerName) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error(`${providerName} request failed:`, response.status, errorText);
    return null;
  }

  return response.json();
}

async function callOpenRouter(input, systemInstruction, generationConfig = {}) {
  if (!openRouterApiKey) return null;

  try {
    const data = await postJson(
      "https://openrouter.ai/api/v1/chat/completions",
      {
        Authorization: `Bearer ${openRouterApiKey}`,
        "X-OpenRouter-Title": "Project Moon Discord Bot",
      },
      {
        model: openRouterModel,
        messages: [
          { role: "system", content: systemInstruction },
          { role: "user", content: input },
        ],
        temperature: generationConfig.temperature ?? 0.9,
        max_tokens: generationConfig.maxOutputTokens ?? 512,
        ...(generationConfig.json
          ? { response_format: { type: "json_object" } }
          : {}),
      },
      "OpenRouter"
    );

    return getOpenAiStyleContent(data);
  } catch (err) {
    console.error("OpenRouter request error:", err);
    return null;
  }
}

async function callAi(input, systemInstruction, generationConfig = {}) {
  return callOpenRouter(input, systemInstruction, generationConfig);
}

function isUnsafeAiMission(text) {
  const unsafePatterns = [
    /자해|자살|살해|죽여|목숨/,
    /훔치|절도|도둑|불법/,
    /폭행|때려|협박|괴롭히/,
    /파괴|부숴|불을\s*붙|태워/,
    /개인정보|비밀번호|계정/,
    /술|담배|마약|약물/,
  ];

  return unsafePatterns.some((pattern) => pattern.test(text));
}

function normalizeAiMission(rawMission) {
  if (!rawMission || typeof rawMission.text !== "string") return null;

  const text = rawMission.text.trim().replace(/\s+/g, " ");

  if (text.length < 8 || text.length > 90) return null;
  if (isUnsafeAiMission(text)) return null;

  const deadlineNumber = Number(rawMission.deadline);
  const deadline = Number.isFinite(deadlineNumber)
    ? Math.max(1, Math.min(30, Math.round(deadlineNumber)))
    : 7;

  return {
    id: 100000 + Math.floor(Math.random() * 900000),
    text,
    deadline,
    source: "ai",
  };
}

async function generateAiMission(user) {
  const rankNames = {
    1: "수행자",
    2: "대행자",
    3: "전령",
  };

  const systemInstruction =
    "너는 한국어 Discord 지령 봇의 지령 생성기다. 짧고 기묘하지만 안전하고 실제로 수행 가능한 지령만 만든다. 폭력, 자해, 불법, 타인 피해, 재산 피해, 개인정보 요구, 위험한 행동은 금지한다. 반드시 JSON 객체 하나만 답한다.";

  const prompt = [
    `사용자 등급: ${rankNames[user.rank] || "수행자"}`,
    `완료한 지령 수: ${user.completed}`,
    `karma: ${user.karma || 0}`,
    "",
    "새로운 지령 하나를 만들어라.",
    "조건:",
    "- 한국어 명령문 한 문장",
    "- 90자 이하",
    "- 일상에서 수행 가능",
    "- 같은 단어와 소재를 반복하지 말 것",
    "- 사진, 퀴즈, 기록 같은 완료 방식은 쓰지 말 것. 완료 방식은 봇이 따로 붙인다.",
    "- 응답은 오직 JSON: {\"text\":\"...\",\"deadline\":7}",
  ].join("\n");

  const output = await callAi(prompt, systemInstruction, {
    temperature: 1.2,
    maxOutputTokens: 700,
    json: true,
  });
  return normalizeAiMission(parseJsonObject(output));
}

async function judgeProofWithAi(mission, proof, answer) {
  if (!openRouterApiKey) {
    return { approved: true, reason: "" };
  }

  const systemInstruction =
    "너는 Discord 지령 봇의 완료 판정기다. 사용자의 답변이 지령과 완료 방식에 충분히 맞는지 판단한다. 엄격하지만 과하게 의심하지 않는다. 반드시 JSON 객체 하나만 답한다.";

  const input = [
    `지령: ${mission.text}`,
    `완료 방식: ${proof.label}`,
    `검사 질문/요구: ${proof.question || proof.prompt || ""}`,
    `사용자 제출: ${answer}`,
    "",
    "답변이 너무 짧거나, 지령과 무관하거나, 질문을 회피하면 반려한다.",
    "응답은 오직 JSON: {\"approved\":true,\"reason\":\"짧은 이유\"}",
  ].join("\n");

  const output = await callAi(input, systemInstruction, {
    temperature: 0.2,
    maxOutputTokens: 500,
    json: true,
  });
  const verdict = parseJsonObject(output);

  if (!verdict || typeof verdict.approved !== "boolean") {
    return { approved: true, reason: "" };
  }

  return {
    approved: verdict.approved,
    reason: String(verdict.reason || "").slice(0, 120),
  };
}

client.once("ready", () => {
  clearTimeout(discordLoginTimer);
  console.log(`로그인 성공: ${client.user.tag}`);
});

client.on("error", (error) => {
  console.error("Discord client error:", error);
});

client.on("warn", (warning) => {
  console.warn("Discord client warning:", warning);
});

client.on("messageCreate", async (message) => {
  if (message.author.bot) return;

  const userId = message.author.id;
  const content = message.content.trim();

  if (content === "!도움말" || content === "!명령어" || content === "!help") {
    message.reply(buildHelpMessage());
    return;
  }

  if (content === "!가입") {
    if (users[userId]) {
      message.reply(`이미 가입되어 있음. (${message.author})`);
      return;
    }

    // 유저 초기 정보
    users[userId] = {
      rank: 1,
      completed: 0,
      nextPromotion: 20,
      currentMission: null,
      joinDate: Date.now(), // 현재 시간을 밀리초(ms)로 저장
      karma: 0,
    };

    // 저장 떄려주시고
    saveJSON("./users.json", users);

    message.reply(`${message.author}\n**May You Find Your Sins.**`);
  }

  if (content === "!내정보") {
    const user = users[userId];

    if (!user) {
      message.reply(`!가입을 입력해 가입할 것. (${message.author})`);
      return;
    }

    // 날짜 문자열로 변환
    const joinDate = new Date(user.joinDate).toLocaleString();

    // 등급? 직급? 아무튼
    const rankNames = {
      1: "수행자",
      2: "대행자",
      3: "전령",
    };

    message.reply(
      `## [ ${message.author} ]\n**${rankNames[user.rank]}**\n수행한 지령: ${
        user.completed
      }개\nkarma: ${user.karma || 0}\n가입일: ${joinDate}`
    );
  }

  if (content === "!지령") {
    const user = users[userId];

    if (!user) {
      return message.reply(`!가입을 입력해 가입할 것. (${message.author})`);
    }

    if (user.currentMission !== null) {
      return message.reply(`진행중인 지령을 완수할 것. (${message.author})`);
    }

    if (user.rank < 3 && user.completed >= user.nextPromotion) {
      const chanceMap = {
        1: 31,
        2: 61,
      };

      const chance = chanceMap[user.rank];
      // 확률 계산
      const random = Math.floor(Math.random() * chance);

      // 승급? 승진? 암튼 좋은거임
      if (random === 0) {
        user.rank += 1;

        if (user.rank < 3) {
          user.nextPromotion = user.completed + 20;
        }

        saveJSON("./users.json", users);

        const rankText = {
          2: "대행자의 일을 수행하라.",
          3: "전령의 일을 수행하라.",
        };

        return message.reply(
          `${message.author}\n**[승급] ${rankText[user.rank]}**`
        );
      }
    }

    let missionList = [];

    // 배열의 괄호 벗겨서 알맹이만 합침
    if (user.rank >= 1) missionList.push(...missions.rank1);
    if (user.rank >= 2) missionList.push(...missions.rank2);
    if (user.rank >= 3) missionList.push(...missions.rank3);

    if (missionList.length === 0) {
      return message.reply(`수행 가능한 지령이 없음. (${message.author})`);
    }

    const mission =
      (await generateAiMission(user)) ||
      missionList[Math.floor(Math.random() * missionList.length)];
    const proof = buildProof(mission);

    user.currentMission = {
      id: mission.id,
      text: mission.text,
      deadline: mission.deadline,
      startTime: Date.now(),
      proof,
    };

    const deadlineText =
      mission.deadline === null ? "평생" : `${mission.deadline}일`;

    saveJSON("./users.json", users);

    message.reply(
      `**[지령]**\n${mission.text}\n기한: ${deadlineText}.`
    );
  }

  if (content === "!현재 지령") {
    const user = users[userId];

    if (!user) {
      message.reply(`!가입을 입력해 가입할 것. (${message.author})`);
      return;
    }

    if (!user.currentMission) {
      message.reply(`현재 수행 중인 지령이 없음. ${message.author}`);
      return;
    }

    const deadlineText =
      user.currentMission.deadline === null
        ? "평생"
        : `${user.currentMission.deadline}일`;
    message.reply(
      `**[현재 지령]**\n${user.currentMission.text}\n기한: ${deadlineText}.`
    );
  }

  if (content === "!완료" || content.startsWith("!완료 ")) {
    const user = users[userId];
    const proofText = getProofText(message, "!완료");

    if (!user) {
      message.reply(`!가입을 입력해 가입할 것. (${message.author})`);
      return;
    }

    if (!user.currentMission) {
      message.reply(`현재 수행 중인 지령이 없음. (${message.author})`);
      return;
    }

    const now = Date.now();

    if (isMissionExpired(user)) {
      user.currentMission = null;
      saveJSON("./users.json", users);
      return message.reply(`지령 기한 초과 (${message.author})`);
    }

    const missionTime = user.currentMission.startTime;

    if (now - missionTime < MIN_COMPLETE_DELAY_MS) {
      message.reply(`[ ${message.author} ]\n지령을 받은 후 5초 뒤 완료 가능.`);
      return;
    }

    const proof = getMissionProof(user);

    if (proof.type === "timer") {
      const elapsedMinutes = (now - missionTime) / MINUTE_MS;

      if (elapsedMinutes < proof.minMinutes) {
        const remaining = Math.ceil(proof.minMinutes - elapsedMinutes);
        return message.reply(
          `[ ${message.author} ]\n아직 시간이 부족함. 약 ${remaining}분 뒤 완료 가능.`
        );
      }

      return completeMission(user, message);
    }

    if (proof.type === "question") {
      proof.pending = true;
      saveJSON("./users.json", users);

      return message.reply(
        `[ ${message.author} ]\n**추궁**\n${proof.question}\n\`!답변 내용\`으로 답할 것.`
      );
    }

    if (proof.type === "quiz") {
      if (!proofText) {
        return message.reply(
          `[ ${message.author} ]\n**퀴즈**\n${proof.question}\n\`!완료 답변내용\`으로 답할 것.`
        );
      }

      if (!hasMeaningfulText(proofText, proof.minLength)) {
        return message.reply(
          `[ ${message.author} ]\n답변이 너무 짧음. ${proof.question}`
        );
      }

      const verdict = await judgeProofWithAi(user.currentMission, proof, proofText);

      if (!verdict.approved) {
        return message.reply(
          `[ ${message.author} ]\n인증 반려: ${verdict.reason || "답변이 지령과 충분히 맞지 않음."}`
        );
      }

      return completeMission(user, message);
    }

    if (proof.type === "creative") {
      if (!proofText || !hasMeaningfulText(proofText, proof.minLength)) {
        return message.reply(
          `[ ${message.author} ]\n${proof.prompt}\n\`!완료 결과물\` 형식으로 제출할 것.`
        );
      }

      const verdict = await judgeProofWithAi(user.currentMission, proof, proofText);

      if (!verdict.approved) {
        return message.reply(
          `[ ${message.author} ]\n인증 반려: ${verdict.reason || "제출물이 지령과 충분히 맞지 않음."}`
        );
      }

      return completeMission(user, message);
    }

    if (proof.type === "checkpoint") {
      const logCount = proof.logs.length;

      if (logCount < proof.requiredLogs) {
        return message.reply(
          `[ ${message.author} ]\n기록이 부족함. 현재 ${logCount}/${proof.requiredLogs}회.\n\`!기록 내용\`으로 남길 것.`
        );
      }

      return completeMission(user, message);
    }

    if (proof.type === "photo") {
      if (!hasImageAttachment(message)) {
        return message.reply(
          `[ ${message.author} ]\n이미지를 첨부하고 \`!완료\`를 입력할 것.`
        );
      }

      return completeMission(user, message);
    }

    return message.reply(
      `[ ${message.author} ]\n알 수 없는 완료 방식임. !현재 지령으로 확인할 것.`
    );
  }

  if (content === "!답변" || content.startsWith("!답변 ")) {
    const user = users[userId];
    const answer = getProofText(message, "!답변");

    if (!user) {
      message.reply(`!가입을 입력해 가입할 것. (${message.author})`);
      return;
    }

    if (!user.currentMission) {
      message.reply(`현재 수행 중인 지령이 없음. (${message.author})`);
      return;
    }

    if (isMissionExpired(user)) {
      user.currentMission = null;
      saveJSON("./users.json", users);
      return message.reply(`지령 기한 초과 (${message.author})`);
    }

    const proof = getMissionProof(user);

    if (proof.type !== "question") {
      return message.reply(
        `[ ${message.author} ]\n지금은 이 답변으로 처리할 수 없음. \`!완료\`로 다시 시도할 것.`
      );
    }

    if (!proof.pending) {
      proof.pending = true;
      saveJSON("./users.json", users);
      return message.reply(
        `[ ${message.author} ]\n먼저 \`!완료\`를 입력해 추궁 질문을 받을 것.\n질문: ${proof.question}`
      );
    }

    if (!hasMeaningfulText(answer, 8)) {
      return message.reply(
        `[ ${message.author} ]\n답변이 너무 짧음.\n질문: ${proof.question}`
      );
    }

    const verdict = await judgeProofWithAi(user.currentMission, proof, answer);

    if (!verdict.approved) {
      return message.reply(
        `[ ${message.author} ]\n인증 반려: ${verdict.reason || "답변이 지령과 충분히 맞지 않음."}`
      );
    }

    return completeMission(user, message);
  }

  if (content === "!기록" || content.startsWith("!기록 ")) {
    const user = users[userId];
    const logText = getProofText(message, "!기록");

    if (!user) {
      message.reply(`!가입을 입력해 가입할 것. (${message.author})`);
      return;
    }

    if (!user.currentMission) {
      message.reply(`현재 수행 중인 지령이 없음. (${message.author})`);
      return;
    }

    if (isMissionExpired(user)) {
      user.currentMission = null;
      saveJSON("./users.json", users);
      return message.reply(`지령 기한 초과 (${message.author})`);
    }

    const proof = getMissionProof(user);

    if (proof.type !== "checkpoint") {
      return message.reply(
        `[ ${message.author} ]\n지금은 기록이 필요한 상태가 아님. \`!완료\`로 다시 시도할 것.`
      );
    }

    if (!hasMeaningfulText(logText, 6)) {
      return message.reply(
        `[ ${message.author} ]\n기록 내용이 너무 짧음. \`!기록 내용\`으로 남길 것.`
      );
    }

    const now = Date.now();
    const lastLog = proof.logs[proof.logs.length - 1];

    if (
      lastLog &&
      now - lastLog.time < proof.minMinutesBetweenLogs * MINUTE_MS
    ) {
      const remaining = Math.ceil(
        (proof.minMinutesBetweenLogs * MINUTE_MS - (now - lastLog.time)) /
          MINUTE_MS
      );
      return message.reply(
        `[ ${message.author} ]\n다음 기록까지 약 ${remaining}분 남음.`
      );
    }

    proof.logs.push({
      text: logText,
      time: now,
    });

    saveJSON("./users.json", users);

    message.reply(
      `[ ${message.author} ]\n기록 저장됨. 현재 ${proof.logs.length}/${proof.requiredLogs}회.`
    );
    return;
  }

  if (content === "!포기") {
    const user = users[userId];

    if (!user) {
      message.reply(`!가입을 입력해 가입할 것. (${message.author})`);
      return;
    }

    if (!user.currentMission) {
      message.reply(`현재 수행 중인 지령이 없음. (${message.author})`);
      return;
    }

    const now = Date.now();
    const missionTime = user.currentMission.startTime;

    if (now - missionTime < MIN_COMPLETE_DELAY_MS) {
      return message.reply(
        `지령을 받은 후 5초 뒤 포기 가능. (${message.author})`
      );
    }

    if (user.karma === undefined) user.karma = 0;

    user.karma += 16;

    const possiblePenalty = Math.floor(user.karma / 3);

    const actualDeduction = Math.min(user.completed, possiblePenalty);

    if (actualDeduction > 0) {
      user.completed -= actualDeduction;
      user.karma -= actualDeduction * 3;
    }

    user.currentMission = null;
    saveJSON("./users.json", users);

    message.reply(
      `[ ${message.author} ]\n지령을 포기했습니다.\n(karma +16 / 지령 수행 횟수 -${actualDeduction} 감소 / 누적 karma: ${user.karma})`
    );
  }
});

// 일어나라
console.log("Discord 로그인 시도 중...");

const discordLoginTimer = setTimeout(() => {
  console.error(
    "Discord 로그인 응답이 20초 이상 지연 중. 인터넷 연결, Discord 토큰, Railway 중복 실행 여부를 확인할 것."
  );
}, 20000);

client.login(getDiscordToken()).catch((error) => {
  clearTimeout(discordLoginTimer);

  if (error.code === "TokenInvalid") {
    console.error(
      "Discord bot token is invalid. Check the Railway variable value and paste only the bot token."
    );
  } else {
    console.error("Discord login failed:", error);
  }

  process.exit(1);
});
