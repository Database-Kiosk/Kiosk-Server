# Kiosk-Server
REST API, Order Management &amp; Database Integration

테이블 주문 키오스크의 백엔드입니다. Node.js(Express 5) + MySQL 8.0으로 고객 주문, 관리자 주문·테이블·메뉴·매출 관리를 제공합니다.

## 문서

- [API 명세서](docs/API.md)
- DB 구조: [`DB/schema.sql`](DB/schema.sql) (신규 설치용), [`DB/migrations/`](DB/migrations) (기존 DB 변경용)

## 실행 환경

- Node.js 22 이상, MySQL 8.0
- 패키지 설치: `npm ci`

## 환경 변수

`.env.example`을 복사해 `.env`를 만들고 값을 채웁니다. `.env`는 Git에 올리지 않습니다.

| 이름 | 설명 |
|---|---|
| `PORT` | 서버 포트 (예: `3000`) |
| `CORS_ORIGIN` | 프론트엔드 주소 (예: `http://localhost:5173`) |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_CONNECTION_LIMIT` | MySQL 접속 정보 |
| `JWT_SECRET` | 관리자 로그인 토큰 서명 키 (32자 이상 임의 문자열) |
| `COOKIE_SECURE` | HTTPS 배포 시 `true`, 로컬 http 개발 시 `false` |

## DB 준비

### 새로 설치하는 경우

```bash
mysql -u <user> -p < DB/schema.sql
```

- `schema.sql`은 `kioskdb` 데이터베이스를 만들고 **기존 테이블을 DROP한 뒤** 다시 만듭니다. 데이터가 있는 DB에는 실행하지 마세요.
- 메뉴·카테고리·테이블 기본 데이터는 포함되어 있지 않습니다.

### 기존 DB를 사용하는 경우 (팀원 로컬 DB 등)

이전 버전의 `schema.sql`로 만든 DB는 아래 순서로 변경합니다.

1. **백업**: `mysqldump -u <user> -p --routines --single-transaction kioskdb > kioskdb_backup.sql`
2. **주문 날짜 인덱스** (#34, 아직 없는 경우만):
   `CREATE INDEX idx_orders_order_time ON orders (order_time);`
   (확인: `SHOW INDEX FROM orders WHERE Key_name = 'idx_orders_order_time';`)
3. **마이그레이션 036** (한 번만 실행):
   `mysql -u <user> -p kioskdb < DB/migrations/036_menu_option_and_order_snapshot.sql`
   - 첫 번째 결과(같은 메뉴의 중복 옵션 이름)가 비어 있어야 합니다. 중복이 있으면 첫 단계에서 실패하고 아무것도 바뀌지 않으므로, 옵션 이름을 고친 뒤 다시 실행합니다.
   - 마지막 결과가 `0, 0`이면 완료입니다.
   - MySQL Workbench의 안전 업데이트 모드에서는 UPDATE가 막힐 수 있으므로 `mysql` 명령줄 실행을 권장합니다.
4. 문제가 생기면 백업으로 복원합니다: `mysql -u <user> -p kioskdb < kioskdb_backup.sql`

### 관리자 계정

```bash
npm run admin:create      # 관리자 계정 생성
npm run admin:password    # 비밀번호 변경
```

## 실행

```bash
npm run db:check   # DB 연결 확인 (DB 이름, 테이블 목록 출력)
npm run dev        # 개발 실행 (파일 변경 시 재시작)
npm start          # 실행
```

업로드한 메뉴 사진은 `public/images/menus/`에 저장되며 Git에 포함되지 않습니다.

## DB 구조 변경 요약 (초기 설계 대비)

| 테이블 | 추가 항목 | 이유 |
|---|---|---|
| `orders` | 인덱스 `idx_orders_order_time (order_time)` | 날짜별 주문·매출 조회 (#34) |
| `menu` | `version` | 여러 관리자의 동시 메뉴 수정 충돌 방지 (#36) |
| `menu_option` | `is_active`, `UNIQUE (menu_id, option_name)` | 옵션 판매 중지(삭제 대신), 같은 메뉴의 옵션 이름 중복 방지 (#36) |
| `orderdetail` | `menu_name`, `category_name` | 주문 당시 이름 보존: 이후 이름이 바뀌어도 과거 주문·매출 유지 (#36) |
| `orderoption` | `option_name` | 주문 당시 옵션 이름 보존 (#36) |

테이블, PK, FK 관계는 초기 설계와 같습니다. 자세한 처리 규칙은 [API 명세서 5장](docs/API.md#5-인증-및-주요-처리-규칙)을 참고하세요.
