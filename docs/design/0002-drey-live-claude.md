---
id: 0002-drey-live-claude
title: Drey에서 열린 Claude 세션 호출
tier: L
status: done
owner: jhjang
created: 2026-11-19
---

# Drey에서 열린 Claude 세션 호출

## 1. 의도 (Intent)

Session Rooms의 토론방에서 사용자가 호출한 Claude 세션을 Drey가 실행 중이면, 같은 프로세스로 요청을 전달하고 같은 토론 요청에 답변을 붙인다. Drey 프로세스와 Claude 세션을 유지한다. 기존 초대의 권한 선택과 승인 정책을 사용한다. 사용자는 이 방식의 구현과 실기기 검증을 요청했다.

## 2. 수용 기준 (Acceptance)

| ID | 수용 기준 | 검증 방법 |
|---|---|---|
| AC-1 | 호출 UI로 요청을 보내면 이미 열린 Drey Claude 세션 ID와 PID가 그대로인 상태에서 입력을 한 번 받는다. | 별도 테스트 프로필의 실제 렌더러 버튼, 입력 전후 FILETIME 및 원래 대화의 peer 이벤트 대조 |
| AC-2 | 같은 입력에 대응하는 완료 답변을 요청 한 건에 한 번 저장하고 렌더러에 표시한다. | 상관관계와 중복 방지 회귀, 실제 토론방에서 reply-to 및 화면의 답변 확인 |
| AC-3 | 작업 중인 대상은 대기하고, 전송 결과가 불명확하면 재시작 후에도 조회만 한다. 기존 대기 요청은 사용자의 건별 다시 확인을 통해 열린 세션으로 보낼 수 있다. | 점유, 신원 변경, 부분 쓰기, 기존 대기, 재시작 및 중복 관찰 회귀 |
| AC-4 | 프로세스와 계정이 일치하는 Windows peer 인증을 사용하고 인증 키는 전송 시에만 메모리에서 다룬다. | 파이프 서버 PID, FILETIME, Drey 부모, 키 바인딩과 데이터 경계 검증 |

## 3. 확정 사실 (Findings)

| 확인된 사실 | 근거 |
|---|---|
| Claude Code 2.1.327의 Windows 파이프로 열린 Drey 세션에 실제 요청 1건을 전달하고 같은 대화에서 답변을 읽었다. | 2026-11-19 세션 …63617d94, 동일 PID 53604, 답변 C511640FD5 |
| 대화 기록의 입력은 `origin.kind = peer`이며 응답은 부모 이벤트에 연결된 `end_turn` assistant 행이다. | 위 실기기 대화에서 해당 요청을 포함한 행과 종료 답변을 대조했다. |
| 현재 참가자 분배기는 응답을 불러올 때 원본 요청과 바인딩, attempt, writer fence를 확인한다. | `replyFromAdapter`와 기존 직접 재개 테스트 |
| Windows에서는 파이프 인증에 성공한 뒤 메시지를 보낸다. 수신 정책은 대상 세션이 적용한다. | [Claude Code 메시징 문서](https://code.claude.com/docs/en/cross-session-messaging#the-sessions-inbox-socket) |

## 4. 유스케이스

```mermaid
flowchart LR
    A[토론방에서 참여자 호출] --> B{Claude 소유 프로세스}
    B -->|유휴 Drey| C[열린 대화로 전송]
    B -->|작업 중| D[대기 후 확인]
    B -->|종료| E[같은 대화 직접 재개]
    C --> F[연결된 답변을 토론방에 표시]
```

## 5. 전달 흐름

```mermaid
flowchart TD
    A[요청과 전송 권한 확인] --> B[원래 UUID와 PID 검증]
    B --> C[Lease와 전송 의도 저장]
    C --> D[대상 파이프에 한 번 쓰기]
    D --> E[원래 대화에 붙은 입력 찾기]
    E --> F[입력과 연결된 완료 답변 찾기]
    F --> G[응답을 한 번 저장]
```

## 6. 상태 전이

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> Prepared: 대상 유휴 및 확인 완료
    Prepared --> Queued: 메시지 쓰기 전 거절 확인
    Prepared --> Unknown: 전송 여부 확인 불가
    Prepared --> Running: 같은 대화에서 매칭된 입력 확인
    Unknown --> Running: 매칭된 입력 확인
    Running --> Completed: 완료 답변과 상관관계 확인
    Unknown --> Completed: 재시작 후 저장된 답변 확인
```

| 상태 | 저장 또는 UI 동작 |
|---|---|
| Queued | 유휴 상태까지 기다리거나 기존 요청의 상태를 다시 확인한다. |
| Prepared | 요청, 발신 의도, 대화 기록 시작 위치를 저장한다. |
| Unknown | 기록에서 증거를 계속 읽는다. |
| Completed | 토론방에는 원래 요청에 대한 답변 한 건을 표시한다. |

## 7. 타이밍

```mermaid
sequenceDiagram
    participant UI as Room UI
    participant Coordinator
    participant Pipe as Claude peer pipe
    participant Log as Original transcript
    UI->>Coordinator: Send followup
    Coordinator->>Coordinator: Store receipt and lease
    Coordinator->>Pipe: Authenticate and write once
    Pipe->>Log: Record input and completed answer
    Coordinator->>Log: Read records for original operation
    Coordinator->>UI: Publish correlated reply
```

파이프 단계에 짧은 유한 실행 시간을 적용한다. 답변을 찾을 때는 준비 시점 이후의 완전한 JSONL 행을 읽는다. 사용자 입력이 달라졌거나 답변의 부모 이벤트를 입증할 수 없으면 연결을 보류한다.

## 8. 데이터

```mermaid
erDiagram
    DELIVERY ||--o{ ATTEMPT : tracks
    ATTEMPT ||--o| JOURNAL : records
    JOURNAL ||--o| SESSION_LEASE : holds
    DELIVERY ||--o| ROOM_REPLY : receives
    DELIVERY {
        string request_id
        bool live_peer_eligible
    }
```

## 9. 변경 지점

| 파일 | 변경 |
|---|---|
| `adapters/claude/drey-peer.js` (신규) | Drey 피어 발견과 텍스트 이벤트 연결 |
| `adapters/claude/drey-peer.ps1` (신규) | Windows 파이프 소유 확인 및 인증 전송 |
| `adapters/claude/direct-session.js` | 기존 바인딩과 전송 기록을 활용한 열린 세션 경로 |
| `adapters/claude/session-lease.js` | 확인된 피어 답변에 대한 lease 해제 |
| `services/coordinator/store.js` | 이후 생성된 호출의 피어 전송 자격 기록 |
| `services/coordinator/participant-dispatcher.js` | 전달 자격과 건별 재확인 연결 |
| `apps/desktop/app.js` | 열린 Drey 대화 사용 조건 표시 |
| `apps/desktop/session-inspector.js` | 참가자 상세 문구 동기화 |
| `tests/drey-peer.test.js` (신규) | 전송 및 응답 확인 경계 회귀 |
| `tests/drey-live-routing.test.js` | 재시작 및 전송 경계 회귀 |

## 10. 잠재 문제

- Drey가 상태를 바꾸는 경쟁은 파이프 입력 직전 검증과 다음 턴 전달로 처리한다.
- SHA256 키 경로, Windows FILETIME, 파이프 서버 PID, 계정을 대조한다.
- 전송을 시도한 이후의 상태 불일치나 사용자의 별도 입력은 동일 요청의 답변 증거가 나올 때까지 확인 대상으로 남긴다.
- Claude 업데이트로 기록과 메시지 프레임 형식이 달라지면 준비 단계에서 보류한다.

## 11. 착수 순서

- [x] 피어 전송, 이벤트 판독, 연결 경계 구현 및 검증 (AC-1, AC-2, AC-4)
- [x] 원래 호출, 영속 전송 상태 및 기존 요청의 재확인 통합 (AC-1, AC-2, AC-3)
- [x] 테스트 프로필의 렌더러와 실제 Drey 세션 왕복 확인 (AC-1, AC-2, AC-3, AC-4)

## 12. 추적성

| AC | 구현 위치 | 근거 |
|---|---|---|
| AC-1 | direct-session 및 drey-peer | 실기기 렌더러 및 원래 프로세스 |
| AC-2 | drey-peer 및 기존 replyFromAdapter | 단일 상관 입력과 완료 답변 |
| AC-3 | Store, Dispatcher, Lease, journal | 기존 대기와 재시작 회귀 |
| AC-4 | Windows helper | 로컬 IPC의 신원과 부작용 경계 |




### Windows 실검증

| 확인한 항목 | 결과 |
|---|---|
| 화면 경로 | 격리 프로필의 실제 Session Rooms 화면에서 원래 Drey 참여자를 멘션하고 보내기를 한 번 눌렀다. |
| 원래 세션 | 기존 UUID 끝자리 `63617d94`, PID 53604 및 시작 시각이 전후 일치했다. Claude Code 2.1.327에서 peer 입력 1건과 그 입력의 완료 답변 1건을 확인했다. |
| 토론방 | 전달 상태가 완료로 바뀌었고 `DREY-ROOMS-REPLY-0A2B1BE9E2`가 답변 카드에 표시됐다. 방의 `reply_request_id`가 호출의 `request_id`와 일치했다. |
| 실패 복구 | 초기 FileStream 시도는 Windows 장치 열기 단계의 예외로 입력 전에 실패했다. 해당 격리 검증의 잠금만 확인해 정리하고 Win32 파이프 호출로 검증했다. |
| 최종 판독기 | 저장된 실제 호출과 대화 기록을 읽기만 해 같은 답변과 이벤트 ID를 다시 추출했다. |
