// .env 파일의 TOKEN 사용 설정
require("dotenv").config();

const { Client, GatewayIntentBits } = require("discord.js");
const fs = require("fs");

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

client.once("ready", () => {
  console.log(`로그인 성공: ${client.user.tag}`);
});

client.on("messageCreate", (message) => {
  if (message.author.bot) return;

  const userId = message.author.id;

  if (message.content === "!가입") {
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

  if (message.content === "!내정보") {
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

  if (message.content === "!지령") {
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

    const mission = missionList[Math.floor(Math.random() * missionList.length)];

    user.currentMission = {
      id: mission.id,
      text: mission.text,
      deadline: mission.deadline,
      startTime: Date.now(),
    };

    const deadlineText =
      mission.deadline === null ? "평생" : `${mission.deadline}일`;

    saveJSON("./users.json", users);

    message.reply(
      `[ ${message.author} ]\n**${mission.text} 기한은 ${deadlineText}.**`
    );
  }

  if (message.content === "!현재 지령") {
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
      `**[ ${message.author} ]**\n**현재 지령**\n${user.currentMission.text} 기한: ${deadlineText}.`
    );
  }

  if (message.content === "!완료") {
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
    // deadline이 null이면 Infinity 적용
    const deadline = user.currentMission.deadline ?? Infinity;
    // 단위 변환 (24*60*60*1000 = 86400000)
    const elapsed = (now - user.currentMission.startTime) / 86400000;

    if (elapsed > deadline) {
      user.currentMission = null;
      saveJSON("./users.json", users);
      return message.reply(`지령 기한 초과 (${message.author})`);
    }

    const missionTime = user.currentMission.startTime;

    if (now - missionTime < 5000) {
      message.reply(`[ ${message.author} ]\n지령을 받은 후 5초 뒤 완료 가능.`);
      return;
    }

    user.completed += 1;
    user.currentMission = null;

    if (user.karma > 0) {
      user.karma -= 1;
    }

    saveJSON("./users.json", users);

    message.reply(`${message.author}\n**[지령 수행]**`);
    return;
  }

  if (message.content === "!포기") {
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

    if (now - missionTime < 5000) {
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
client.login(process.env.TOKEN);
