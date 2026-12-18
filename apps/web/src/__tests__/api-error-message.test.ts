import { describe, expect, it } from "vitest";
import { API_EXACT_MESSAGES, API_MESSAGE_TEMPLATES, translateApiMessage } from "../lib/api-error-message";
import { consoleKo } from "../lib/console-messages";

const ko = (key: string) => consoleKo[key] ?? key;
const identity = (key: string) => key;

describe("translateApiMessage", () => {
  it("translates exact messages", () => {
    expect(translateApiMessage("Device is already placed in a rack", ko)).toBe("장비가 이미 랙에 배치되어 있습니다.");
    expect(translateApiMessage("An identical cable already exists", ko)).toBe("동일한 케이블이 이미 있습니다.");
  });

  it("has a Korean translation for every exact message and template", () => {
    for (const key of [...API_EXACT_MESSAGES, ...API_MESSAGE_TEMPLATES]) expect(consoleKo[key], key).toBeTruthy();
  });

  it("translates parameterized messages", () => {
    expect(translateApiMessage("Units 5-6 are already occupied", ko)).toBe("5-6U 위치가 이미 사용 중입니다.");
    expect(translateApiMessage("Unit 3 is already occupied by line 2", ko)).toBe("3U 위치가 2번째 줄에서 이미 사용 중입니다.");
    expect(translateApiMessage("Units 1-2 are already occupied by line 4", ko)).toBe("1-2U 위치가 4번째 줄에서 이미 사용 중입니다.");
    expect(translateApiMessage("Placement exceeds the rack height of 42U", ko)).toBe("배치가 랙 높이(42U)를 초과합니다.");
    expect(translateApiMessage("Cannot shrink below 40U while units are placed there", ko)).toBe("40U 위치에 유닛이 배치되어 있어 그 아래로 줄일 수 없습니다.");
    expect(translateApiMessage("Device \"nodev\" was not found or is not accessible", ko)).toBe("장비 \"nodev\"을(를) 찾을 수 없거나 접근할 수 없습니다.");
    expect(translateApiMessage("Several devices match IP address \"10.0.0.1\"", ko)).toContain("10.0.0.1");
    expect(translateApiMessage("Port \"1F\" does not exist on patch panel \"PP-1\"", ko)).toBe("패치 패널 \"PP-1\"에 포트 \"1F\"이(가) 없습니다.");
    expect(translateApiMessage("Missing required columns: rack, start_unit", ko)).toBe("필수 열이 없습니다: rack, start_unit");
  });

  it("translates rate limit messages", () => {
    expect(translateApiMessage("Rate limit exceeded, retry in 1 second", ko)).toBe("요청이 너무 많습니다. 1초 후 다시 시도하세요.");
    expect(translateApiMessage("Rate limit exceeded, retry in 30 seconds", ko)).toBe("요청이 너무 많습니다. 30초 후 다시 시도하세요.");
    expect(translateApiMessage("Rate limit exceeded, retry in 1 minute", ko)).toBe("요청이 너무 많습니다. 1분 후 다시 시도하세요.");
    expect(translateApiMessage("Rack not found", ko)).toBe("랙을 찾을 수 없습니다.");
  });

  it("translates nested end messages", () => {
    expect(translateApiMessage("End A: Device \"x\" was not found or is not accessible", ko)).toBe("A단: 장비 \"x\"을(를) 찾을 수 없거나 접근할 수 없습니다.");
    expect(translateApiMessage("End B: port is already connected by line 3", ko)).toBe("B단: 포트가 이미 3번째 줄에서 연결되었습니다.");
    expect(translateApiMessage("End B: port is already connected by another cable", ko)).toBe("B단: 포트가 이미 다른 케이블로 연결되어 있습니다.");
  });

  it("returns the original text for unknown messages and untranslated locales", () => {
    expect(translateApiMessage("Something unexpected", ko)).toBe("Something unexpected");
    expect(translateApiMessage("Units 5-6 are already occupied", identity)).toBe("Units 5-6 are already occupied");
    expect(translateApiMessage("End A: Port \"x\" does not exist on patch panel \"y\"", identity)).toBe("End A: Port \"x\" does not exist on patch panel \"y\"");
  });
});
