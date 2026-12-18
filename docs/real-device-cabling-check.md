# Real-device cabling check / 실장비 케이블링 점검

English first, 한국어는 아래 [한국어](#한국어)에 있습니다.

# English

A practical checklist for testing NetPulse cabling (LLDP cable suggestions and the Verification tab) on real switches and servers. Fill in the [results table](#results-table-template) at the end and send it back.

## 1. Prerequisites

- NetPulse can reach each device over SNMP (v2c community or v3 user) on UDP 161, and the SNMP view allows the LLDP-MIB (`1.0.8802.1.1.2`), IF-MIB (`1.3.6.1.2.1.2`, `1.3.6.1.2.1.31`) and IP-MIB ARP (`1.3.6.1.2.1.4.22`).
- LLDP is enabled globally and per port on every device you test, and at least two tested devices are cabled to each other.
- Each device advertises a management address (LLDP management address TLV). NetPulse identifies a neighbor by the IPv4 address in `lldpRemManAddrTable`; a neighbor without one is not discovered.

### Enable LLDP

| Platform | Commands (verify against your OS version) |
| --- | --- |
| Cisco IOS / IOS-XE | `conf t` → `lldp run` (per port if needed: `interface Gi1/0/1` → `lldp transmit` / `lldp receive`). Check: `show lldp neighbors detail` |
| Juniper Junos | `set protocols lldp interface all` and `set protocols lldp management-address <ip>`; `commit`. Check: `show lldp neighbors` |
| Arista EOS | `lldp run` is on by default; set `lldp management-address vrf default <interface>` if needed. Check: `show lldp neighbors detail` |
| HPE Aruba AOS-CX | `lldp` (global), per port `interface 1/1/1` → `lldp transmit` / `lldp receive`; `lldp management-ipv4-address <ip>`. Check: `show lldp neighbor-info` |
| Huawei VRP | `system-view` → `lldp enable`; `lldp management-address <ip>`. Check: `display lldp neighbor brief` |
| Linux lldpd | `apt install lldpd` (or `dnf install lldpd`), `systemctl enable --now lldpd`, optionally `lldpcli configure system ip management pattern <ip>`. Check: `lldpcli show neighbors detail`. For SNMP, run `lldpd -x` (AgentX) with `snmpd` configured with `master agentx`. |

## 2. Check the data over SNMP first

Replace the community and address. For v3 use `-v3 -l authPriv -u <user> -a SHA -A <authpass> -x AES -X <privpass>`. Use `-On` for numeric OIDs.

```bash
# Remote neighbors: index is <timeMark>.<lldpRemLocalPortNum>.<remIndex>
snmpwalk -v2c -c <community> -On <ip> 1.0.8802.1.1.2.1.4.1
# Neighbor management addresses (NetPulse reads the IPv4 from the OID suffix)
snmpwalk -v2c -c <community> -On <ip> 1.0.8802.1.1.2.1.4.2
# Local port table (port id 1.0.8802.1.1.2.1.3.7.1.3, port description ...3.7.1.4)
snmpwalk -v2c -c <community> -On <ip> 1.0.8802.1.1.2.1.3.7
# Interface names and indexes
snmpwalk -v2c -c <community> -On <ip> 1.3.6.1.2.1.31.1.1.1.1   # ifName
snmpwalk -v2c -c <community> -On <ip> 1.3.6.1.2.1.2.2.1.2      # ifDescr
```

NetPulse reads these columns (`packages/polling-engine/src/discovery.ts`): `lldpRemSysName` `…4.1.1.9`, `lldpRemSysDesc` `…4.1.1.10`, `lldpRemPortId` `…4.1.1.7`, `lldpRemManAddr` `…4.2.1.4`, `lldpLocPortId` `…3.7.1.3`, `lldpLocPortDesc` `…3.7.1.4`.

Record:

1. **Local table present?** Does the `1.0.8802.1.1.2.1.3.7` walk return rows with a non-empty `lldpLocPortId` or `lldpLocPortDesc`? Some devices return nothing or only the chassis scalars.
2. **Does `lldpLocPortNum` equal `ifIndex`?** In `lldpRemTable` rows, the second index component after the OID prefix is `lldpRemLocalPortNum`. For example `1.0.8802.1.1.2.1.4.1.1.9.0.17.1` means timeMark `0`, local port number `17`, remote index `1`. Find the interface with `ifIndex` 17 in the `ifName` walk (`…31.1.1.1.1.17`) and check that it is the physical port the cable is plugged into. Compare every neighbor, not just one.

### What NetPulse does with it

- If the local port table has a name for that port number, the link uses it (source **LLDP**).
- If not, NetPulse assumes `lldpRemLocalPortNum` is the `ifIndex` and looks the name up in the interfaces it already polled for that device (source **LLDP (inferred)**). This is correct only if the numbers match `ifIndex`. That is why polling the device first matters.
- If neither works, the link has no local port (**local port unknown**).

| Local table | locPortNum == ifIndex | Expected outcome |
| --- | --- | --- |
| Present | any | Suggestion with source LLDP. Correct. |
| Absent | Yes | Suggestion with source LLDP (inferred). Correct. |
| Absent | No | Inferred port is wrong (a different port gets the suggestion) or does not exist in the interface list (unresolved). Do not approve blindly. |
| Absent and no interface for that number | n/a | Verification shows "local port unknown" or "The local port was inferred from its port number and does not match a registered port." |

## 3. Steps in NetPulse

1. **Add devices** with correct SNMP settings (Devices → Add). Add at least two devices that are cabled to each other.
2. **Poll**: wait for a successful poll so interfaces are stored (needed for inferred ports).
3. Open each device → **Cabling** tab → **Import interfaces as ports**. Confirm the port names match the real names (`ifName`).
4. Run **discovery** (Discovery → Run discovery). Check Topology for the link and that the scan reports no LLDP errors.
5. Cables → **Generate suggestions from LLDP**. Review the **Suggested** list and note the source of each row (LLDP, LLDP (inferred)).
6. Open the **Verification** tab for the latest run and review created, removed, conflicts and unmatched links.

### Expected results and what to do

- **Source LLDP**: compare with the physical cable. Approve if right; reject if wrong (and add the cable manually).
- **Source LLDP (inferred)** and your table says `locPortNum == ifIndex`: it should be right. Spot-check one or two links physically, then approve.
- **Source LLDP (inferred)** and the numbers do **not** match: the suggestion is probably on the wrong port. Reject it and add the cable manually. Record the device in the results table.
- **Unmatched: port not found / inferred port unresolved**: the port is not imported yet. Use "Import interfaces as ports" on the row (or from the device's Cabling tab), then generate suggestions again.
- **Unmatched: local port unknown**: the device did not report a usable local port. Add the cable manually.
- **Unmatched: same port**: both ends resolve to the same port, which indicates a wrong mapping. Check the port names on both devices; add the cable manually.
- **Conflicts**: a port is already used by a confirmed cable. Decide which one is right; remove or reject the wrong one.
- Approving or rejecting is safe to repeat; rejected LLDP suggestions are not re-created by the next run.

## Results table template

| Vendor | Model | OS version | Local table present (Y/N) | locPortNum == ifIndex (Y/N) | Suggestion outcome (LLDP / inferred ok / inferred wrong / unknown) | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| | | | | | | |
| | | | | | | |
| | | | | | | |

---

# 한국어

실제 스위치·서버에서 NetPulse 케이블링 기능(LLDP 케이블 추천, 검증 탭)을 시험하기 위한 점검표입니다. 마지막의 [결과 표](#결과-표-양식)를 채워 전달해 주세요.

## 1. 사전 조건

- NetPulse가 각 장비에 UDP 161로 SNMP(v2c 커뮤니티 또는 v3 사용자)에 접근할 수 있고, SNMP view가 LLDP-MIB(`1.0.8802.1.1.2`), IF-MIB(`1.3.6.1.2.1.2`, `1.3.6.1.2.1.31`), IP-MIB ARP(`1.3.6.1.2.1.4.22`)를 허용해야 합니다.
- 시험할 모든 장비에서 LLDP가 전역과 포트별로 켜져 있고, 시험 장비 중 최소 두 대가 서로 케이블로 연결되어 있어야 합니다.
- 각 장비가 관리 주소(LLDP management address TLV)를 광고해야 합니다. NetPulse는 `lldpRemManAddrTable`의 IPv4 주소로 이웃을 식별하므로 관리 주소가 없는 이웃은 발견되지 않습니다.

### LLDP 켜기

| 플랫폼 | 명령 (OS 버전에 맞게 확인) |
| --- | --- |
| Cisco IOS / IOS-XE | `conf t` → `lldp run` (필요하면 포트별로 `interface Gi1/0/1` → `lldp transmit` / `lldp receive`). 확인: `show lldp neighbors detail` |
| Juniper Junos | `set protocols lldp interface all`, `set protocols lldp management-address <ip>`, `commit`. 확인: `show lldp neighbors` |
| Arista EOS | 기본적으로 `lldp run`이 켜져 있음. 필요하면 `lldp management-address vrf default <interface>`. 확인: `show lldp neighbors detail` |
| HPE Aruba AOS-CX | 전역 `lldp`, 포트별 `interface 1/1/1` → `lldp transmit` / `lldp receive`, `lldp management-ipv4-address <ip>`. 확인: `show lldp neighbor-info` |
| Huawei VRP | `system-view` → `lldp enable`, `lldp management-address <ip>`. 확인: `display lldp neighbor brief` |
| Linux lldpd | `apt install lldpd`(또는 `dnf install lldpd`), `systemctl enable --now lldpd`, 필요하면 `lldpcli configure system ip management pattern <ip>`. 확인: `lldpcli show neighbors detail`. SNMP로 읽으려면 `lldpd -x`(AgentX)로 실행하고 `snmpd`에 `master agentx`를 설정합니다. |

## 2. 먼저 SNMP로 데이터 확인

커뮤니티와 주소를 바꿔 실행하세요. v3는 `-v3 -l authPriv -u <user> -a SHA -A <authpass> -x AES -X <privpass>`를 사용합니다. 숫자 OID로 보려면 `-On`을 붙입니다.

```bash
# 원격 이웃: 인덱스는 <timeMark>.<lldpRemLocalPortNum>.<remIndex>
snmpwalk -v2c -c <community> -On <ip> 1.0.8802.1.1.2.1.4.1
# 이웃 관리 주소 (NetPulse는 OID 끝에서 IPv4를 읽음)
snmpwalk -v2c -c <community> -On <ip> 1.0.8802.1.1.2.1.4.2
# 로컬 포트 테이블 (포트 ID 1.0.8802.1.1.2.1.3.7.1.3, 포트 설명 ...3.7.1.4)
snmpwalk -v2c -c <community> -On <ip> 1.0.8802.1.1.2.1.3.7
# 인터페이스 이름과 인덱스
snmpwalk -v2c -c <community> -On <ip> 1.3.6.1.2.1.31.1.1.1.1   # ifName
snmpwalk -v2c -c <community> -On <ip> 1.3.6.1.2.1.2.2.1.2      # ifDescr
```

NetPulse가 읽는 열(`packages/polling-engine/src/discovery.ts`): `lldpRemSysName` `…4.1.1.9`, `lldpRemSysDesc` `…4.1.1.10`, `lldpRemPortId` `…4.1.1.7`, `lldpRemManAddr` `…4.2.1.4`, `lldpLocPortId` `…3.7.1.3`, `lldpLocPortDesc` `…3.7.1.4`.

기록할 항목:

1. **로컬 테이블 존재 여부**: `1.0.8802.1.1.2.1.3.7` walk가 `lldpLocPortId` 또는 `lldpLocPortDesc` 값이 비어 있지 않은 행을 반환하나요? 아무것도 반환하지 않거나 섀시 스칼라만 반환하는 장비도 있습니다.
2. **`lldpLocPortNum`이 `ifIndex`와 같은지**: `lldpRemTable` 행에서 OID 접두사 뒤 두 번째 인덱스가 `lldpRemLocalPortNum`입니다. 예를 들어 `1.0.8802.1.1.2.1.4.1.1.9.0.17.1`은 timeMark `0`, 로컬 포트 번호 `17`, 원격 인덱스 `1`입니다. `ifName` walk에서 `ifIndex` 17(`…31.1.1.1.1.17`)을 찾아, 실제로 케이블이 꽂힌 물리 포트인지 확인하세요. 한 이웃만이 아니라 모든 이웃을 비교하세요.

### NetPulse의 동작

- 로컬 포트 테이블에 해당 포트 번호의 이름이 있으면 그 이름을 씁니다(출처 **LLDP**).
- 없으면 `lldpRemLocalPortNum`을 `ifIndex`로 간주하고, 이미 폴링해 저장한 해당 장비의 인터페이스에서 이름을 찾습니다(출처 **LLDP (inferred)**). 번호가 `ifIndex`와 같을 때만 정확하므로 장비를 먼저 폴링해야 합니다.
- 둘 다 안 되면 로컬 포트가 없는 링크가 됩니다(**local port unknown**).

| 로컬 테이블 | locPortNum == ifIndex | 기대 결과 |
| --- | --- | --- |
| 있음 | 무관 | 출처 LLDP 추천. 정확함. |
| 없음 | 예 | 출처 LLDP (inferred) 추천. 정확함. |
| 없음 | 아니오 | 추정 포트가 틀림(다른 포트에 추천됨) 또는 인터페이스 목록에 없음(미해결). 그대로 승인하지 마세요. |
| 없음, 해당 번호의 인터페이스도 없음 | 해당 없음 | 검증 탭에 "local port unknown" 또는 "로컬 포트를 포트 번호로 추정했지만 등록된 포트와 일치하지 않습니다."가 표시됨. |

## 3. NetPulse에서 할 일

1. **장비 추가**: 올바른 SNMP 설정으로 장비를 추가합니다(Devices → Add). 서로 케이블로 연결된 장비를 최소 두 대 추가하세요.
2. **폴링**: 폴링이 성공해 인터페이스가 저장될 때까지 기다립니다(추정 포트에 필요).
3. 각 장비 → **Cabling** 탭 → **Import interfaces as ports**. 포트 이름이 실제 이름(`ifName`)과 같은지 확인합니다.
4. **디스커버리** 실행(Discovery → Run discovery). 토폴로지에서 링크를 확인하고 스캔에 LLDP 오류가 없는지 봅니다.
5. Cables → **Generate suggestions from LLDP**. **Suggested** 목록을 검토하고 각 행의 출처(LLDP, LLDP (inferred))를 기록합니다.
6. 최근 실행의 **Verification** 탭에서 생성·삭제·충돌·미매칭 링크를 검토합니다.

### 기대 결과와 대응

- **출처 LLDP**: 실제 케이블과 비교해 맞으면 승인, 틀리면 거부하고 케이블을 수동으로 추가합니다.
- **출처 LLDP (inferred)** 이고 위 표에서 `locPortNum == ifIndex`: 정확해야 합니다. 한두 링크를 실물로 확인한 뒤 승인하세요.
- **출처 LLDP (inferred)** 인데 번호가 **일치하지 않음**: 잘못된 포트에 추천됐을 가능성이 큽니다. 거부하고 케이블을 수동으로 추가한 뒤 결과 표에 장비를 기록하세요.
- **미매칭: port not found / inferred port unresolved**: 포트가 아직 가져와지지 않았습니다. 행의 "Import interfaces as ports"(또는 장비 Cabling 탭)로 가져온 뒤 추천을 다시 생성하세요.
- **미매칭: local port unknown**: 장비가 쓸 수 있는 로컬 포트를 알려 주지 않았습니다. 케이블을 수동으로 추가하세요.
- **미매칭: same port**: 양 끝이 같은 포트로 해석됐다면 매핑이 잘못된 것입니다. 두 장비의 포트 이름을 확인하고 케이블을 수동으로 추가하세요.
- **충돌**: 포트가 이미 확정 케이블로 사용 중입니다. 어느 쪽이 맞는지 판단해 틀린 쪽을 삭제하거나 거부하세요.
- 승인·거부는 반복해도 안전하며, 거부한 LLDP 추천은 다음 실행에서 다시 만들어지지 않습니다.

## 결과 표 양식

| 제조사 | 모델 | OS 버전 | 로컬 테이블 있음 (Y/N) | locPortNum == ifIndex (Y/N) | 추천 결과 (LLDP / 추정 정확 / 추정 오류 / unknown) | 비고 |
| --- | --- | --- | --- | --- | --- | --- |
| | | | | | | |
| | | | | | | |
| | | | | | | |
