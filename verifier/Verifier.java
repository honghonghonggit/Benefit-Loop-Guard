import java.math.BigInteger;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * 탐지기의 주장을 처음부터 다시 확인하는 독립 검산기.
 * 탐지기(TypeScript)의 코드를 옮기지 않고 docs/PROOF_FORMAT.md와 규칙표만 보고 만들었다.
 * 같은 실수를 두 번 하지 않는 한, 한쪽의 해석 오류는 값이 어긋나는 것으로 드러난다.
 *
 * 실행: java verifier/Verifier.java proof.json ...
 */
public class Verifier {
    static final int SCALE = 50;

    public static void main(String[] args) throws Exception {
        if (args.length == 0) {
            System.err.println("사용법: java verifier/Verifier.java 증명파일.json ...");
            System.exit(3);
        }
        int failed = 0;
        for (String file : args) {
            Map<String, Object> doc = obj(new Json(Files.readString(Path.of(file))).read());
            String error = check(doc);
            if (error == null) System.out.println("확인: " + file + " 이익 " + doc.get("lower") + ", 상한 " + doc.get("upper"));
            else {
                System.out.println("거절: " + file + " " + error);
                failed++;
            }
        }
        System.exit(failed == 0 ? 0 : 1);
    }

    static String check(Map<String, Object> doc) {
        Rules rules = new Rules(obj(doc.get("catalog")), obj(doc.get("scenario")));
        try {
            long profit = new Ledger(rules).run(list(doc.get("plan")));
            if (profit != num(doc, "lower", 0)) return "거래를 실행한 이익이 " + profit + "입니다";
        } catch (IllegalStateException e) {
            return "실행할 수 없는 거래: " + e.getMessage();
        }
        BigInteger upper = new Bound(rules).of(obj(doc.get("proof")), new HashMap<>());
        if (upper == null) return "상한 증명이 성립하지 않습니다";
        if (!upper.equals(BigInteger.valueOf(num(doc, "upper", 0)))) return "증명에서 나온 상한이 " + upper + "입니다";
        return null;
    }

    // ---------- 규칙표 ----------

    record Card(String id, int delay, Long limit, Set<String> notSpend) {}

    record Step(String id, String from, String to, long in, long out, long fee, long min, long max, long perDay, Long perMonth, int delay, Set<String> tags, List<String> pay) {}

    record Benefit(String id, String kind, long value, String asset, long minAmount, Long perTx, Long perMonth, Long count, String needCard, long needAmount, String exclusive, String pool, int delay, Map<String, Object> match) {
        long forAmount(long amount) {
            if (amount < minAmount) return 0;
            long r = switch (kind) {
                case "rate" -> Math.multiplyExact(amount, value) / 10000;
                case "fixed" -> value;
                case "remainder" -> amount % value;
                default -> throw new IllegalArgumentException("모르는 혜택 " + kind);
            };
            return perTx == null ? r : Math.min(r, perTx);
        }

        boolean fits(Step s, Card c) {
            if (match.containsKey("instruments") && (c == null || !strings(match.get("instruments")).contains(c.id()))) return false;
            if (match.containsKey("steps") && !strings(match.get("steps")).contains(s.id())) return false;
            if (match.containsKey("tags") && strings(match.get("tags")).stream().noneMatch(s.tags()::contains)) return false;
            return !match.containsKey("excludeTags") || strings(match.get("excludeTags")).stream().noneMatch(s.tags()::contains);
        }
    }

    /** 단계 하나를 결제 수단 하나로 하는 행동 */
    record Way(String key, Step step, Card card, List<Benefit> benefits) {
        boolean countsAsSpend() {
            return card != null && step.tags().stream().noneMatch(card.notSpend()::contains);
        }
    }

    static class Rules {
        final String cash;
        final List<String> assets = new ArrayList<>();
        final Map<String, Card> cards = new LinkedHashMap<>();
        final List<Step> steps = new ArrayList<>();
        final List<Benefit> benefits = new ArrayList<>();
        final Map<String, Long> pools = new LinkedHashMap<>();
        final Map<String, Way> ways = new LinkedHashMap<>();
        final long capital;
        final int days;
        final int month;
        final Map<String, Object> prior;
        final Map<String, Object> everyday;

        Rules(Map<String, Object> c, Map<String, Object> s) {
            cash = (String) c.get("cash");
            capital = num(s, "capital", 0);
            days = (int) num(s, "days", 0);
            month = (int) num(s, "monthDays", 30);
            prior = s.containsKey("priorSpend") ? obj(s.get("priorSpend")) : Map.of();
            everyday = s.containsKey("everydaySpend") ? obj(s.get("everydaySpend")) : Map.of();
            for (Object o : list(c.get("assets"))) assets.add((String) obj(o).get("id"));
            for (Object o : list(c.get("instruments"))) {
                Map<String, Object> i = obj(o);
                Card card = new Card((String) i.get("id"), (int) num(i, "floatDays", 0), opt(i, "creditLimit"), new HashSet<>(strings(i.get("spendExcludeTags"))));
                cards.put(card.id(), card);
            }
            long usualPerDay = num(s, "defaultTxPerDay", 10);
            for (Object o : list(c.get("steps"))) {
                Map<String, Object> t = obj(o);
                steps.add(new Step((String) t.get("id"), (String) t.get("from"), (String) t.get("to"), num(t, "inLot", 0), num(t, "outLot", 0), num(t, "feePerTx", 0), num(t, "minUnits", 1), num(t, "maxUnits", 0),
                    num(t, "maxTxPerDay", usualPerDay), opt(t, "maxUnitsPerMonth"), (int) num(t, "delayDays", 0), new HashSet<>(strings(t.get("tags"))), strings(t.get("payWith"))));
            }
            for (Object o : list(c.get("benefits"))) {
                Map<String, Object> b = obj(o);
                Map<String, Object> r = obj(b.get("reward"));
                String kind = (String) r.get("kind");
                Map<String, Object> need = b.containsKey("requiresSpend") ? obj(b.get("requiresSpend")) : null;
                benefits.add(new Benefit((String) b.get("id"), kind, num(r, kind.equals("rate") ? "bp" : kind.equals("fixed") ? "amount" : "modulus", 0), (String) b.get("payAsset"), num(b, "minAmount", 0), opt(b, "perTxCap"),
                    opt(b, "monthlyCap"), opt(b, "monthlyCount"), need == null ? null : (String) need.get("instrument"), need == null ? 0 : num(need, "amount", 0), (String) b.get("stackGroup"), (String) b.get("capGroup"),
                    (int) num(b, "delayDays", 0), obj(b.get("match"))));
            }
            if (c.containsKey("capGroups")) for (Object o : list(c.get("capGroups"))) pools.put((String) obj(o).get("id"), num(obj(o), "monthlyCap", 0));
            for (Step t : steps) {
                List<Card> pays = new ArrayList<>();
                for (String p : t.pay()) pays.add(cards.get(p));
                if (pays.isEmpty()) pays.add(null);
                for (Card card : pays) {
                    String key = card == null ? t.id() : t.id() + "@" + card.id();
                    ways.put(key, new Way(key, t, card, benefits.stream().filter(b -> b.fits(t, card)).toList()));
                }
            }
        }

        long usual(String card) {
            return num(everyday, card, 0);
        }
    }

    // ---------- 장부 ----------

    /** 거래를 순서대로 실행한다. 날짜별 예정 금액을 미리 적어 두고 하루씩 넘긴다. */
    static class Ledger {
        final Rules rules;
        final Map<String, Long> held = new HashMap<>();
        final Map<String, Long> used = new HashMap<>();
        final TreeMap<Integer, Map<String, Long>> incoming = new TreeMap<>();
        final TreeMap<Integer, Long> bills = new TreeMap<>();
        int today = 0;

        Ledger(Rules rules) {
            this.rules = rules;
            held.put(rules.cash, rules.capital);
        }

        long run(List<Object> plan) {
            for (Object o : plan) {
                Map<String, Object> tx = obj(o);
                int day = (int) num(tx, "day", 0);
                need(day >= today && day < rules.days, "날짜 " + day);
                while (today < day) nextDay();
                String card = (String) tx.get("instrument");
                Way way = rules.ways.get(card == null ? (String) tx.get("step") : tx.get("step") + "@" + card);
                need(way != null, "없는 행동 " + tx.get("step"));
                trade(way, num(tx, "units", 0), strings(tx.get("claims")));
            }
            while (today < rules.days) nextDay();
            long cash = held.get(rules.cash);
            for (Map<String, Long> m : incoming.values()) cash += m.getOrDefault(rules.cash, 0L);
            for (long b : bills.values()) cash -= b;
            need(cash >= 0, "갚지 못한 대금");
            return cash - rules.capital;
        }

        void nextDay() {
            Long bill = bills.remove(today);
            if (bill != null) held.merge(rules.cash, -bill, Long::sum);
            need(held.get(rules.cash) >= 0, today + "일째 대금 부족");
            today++;
            if (today >= rules.days) return;
            Map<String, Long> in = incoming.remove(today);
            if (in != null) in.forEach((asset, v) -> held.merge(asset, v, Long::sum));
        }

        void trade(Way way, long units, List<String> claims) {
            Step s = way.step();
            Card card = way.card();
            int m = today / rules.month;
            long amount = Math.multiplyExact(units, s.in());
            need(units >= s.min() && units <= s.max(), s.id() + " 수량");
            need(count("tx/" + s.id() + "/" + today, 1) <= s.perDay(), s.id() + " 하루 횟수");
            need(count("units/" + s.id() + "/" + m, units) <= (s.perMonth() == null ? Long.MAX_VALUE : s.perMonth()), s.id() + " 월 한도");
            if (card != null && card.limit() != null) {
                long open = amount;
                for (int d = Math.max(0, today - Math.max(card.delay(), 1) + 1); d <= today; d++) open += used.getOrDefault("card/" + card.id() + "/" + d, 0L);
                need(open <= card.limit(), card.id() + " 이용 한도");
            }

            Map<String, Long> rewards = new LinkedHashMap<>();
            Map<String, Long> fromPool = new HashMap<>();
            Set<String> exclusive = new HashSet<>();
            for (String id : claims) {
                if (rewards.containsKey(id)) continue;
                Benefit b = way.benefits().stream().filter(x -> x.id().equals(id)).findFirst().orElse(null);
                need(b != null, id + " 대상 아님");
                need(b.exclusive() == null || exclusive.add(b.exclusive()), id + " 중복 적용");
                long r = b.forAmount(amount);
                if (b.needCard() != null && used.getOrDefault("spend/" + b.needCard() + "/" + (m - 1), 0L) + rules.usual(b.needCard()) + (m == 0 ? num(rules.prior, b.needCard(), 0) : 0) < b.needAmount()) r = 0;
                if (b.count() != null && used.getOrDefault("count/" + id + "/" + m, 0L) >= b.count()) r = 0;
                if (b.perMonth() != null) r = Math.min(r, b.perMonth() - used.getOrDefault("reward/" + id + "/" + m, 0L));
                if (b.pool() != null) {
                    r = Math.min(r, rules.pools.get(b.pool()) - used.getOrDefault("pool/" + b.pool() + "/" + m, 0L) - fromPool.getOrDefault(b.pool(), 0L));
                    fromPool.merge(b.pool(), r, Long::sum);
                }
                rewards.put(id, r);
            }

            if (card != null && card.delay() > 0) bills.merge(today + card.delay(), amount, Long::sum);
            else {
                held.merge(s.from(), -amount, Long::sum);
                need(held.get(s.from()) >= 0, s.from() + " 잔액 부족");
            }
            if (card != null) {
                count("card/" + card.id() + "/" + today, amount);
                if (way.countsAsSpend()) count("spend/" + card.id() + "/" + m, amount);
            }
            receive(s.to(), units * s.out() - s.fee(), s.delay());
            for (Benefit b : way.benefits()) {
                long r = rewards.getOrDefault(b.id(), 0L);
                if (r <= 0) continue;
                receive(b.asset(), r, b.delay());
                count("count/" + b.id() + "/" + m, 1);
                count("reward/" + b.id() + "/" + m, r);
                if (b.pool() != null) count("pool/" + b.pool() + "/" + m, r);
            }
        }

        void receive(String asset, long amount, int delay) {
            if (delay == 0) held.merge(asset, amount, Long::sum);
            else incoming.computeIfAbsent(today + delay, k -> new HashMap<>()).merge(asset, amount, Long::sum);
        }

        long count(String key, long amount) {
            return used.merge(key, amount, Long::sum);
        }

        static void need(boolean ok, String why) {
            if (!ok) throw new IllegalStateException(why);
        }
    }

    // ---------- 상한 ----------

    /** 식을 한꺼번에 만들지 않고 이름으로 찾아 쓴다. 이름마다 왼쪽 계수, 오른쪽 값, 등식 여부를 갖는다. */
    static class Bound {
        record Line(Map<String, BigInteger> left, long right, boolean equal) {}

        final Rules rules;
        final Map<String, Line> lines = new HashMap<>();
        /** 상한이 있는 변수. 없는 이름은 잔액과 최종 현금뿐이다. */
        final Map<String, Long> top = new HashMap<>();
        final Set<String> whole = new HashSet<>();
        final Set<String> open = new HashSet<>();

        Bound(Rules r) {
            rules = r;
            int months = (r.days + r.month - 1) / r.month;
            Map<String, Map<String, Long>> balance = new HashMap<>();
            for (int t = 0; t < r.days; t++) for (Way w : r.ways.values()) day(w, t, balance);

            for (int t = 0; t < r.days; t++) {
                for (Step s : r.steps) {
                    if (s.pay().size() < 2) continue;
                    Map<String, Long> left = new HashMap<>();
                    for (Way w : r.ways.values()) if (w.step() == s) left.put("tx/" + w.key() + "/" + t, 1L);
                    line("dayTx/" + s.id() + "/" + t, left, s.perDay(), false);
                }
                for (Card c : r.cards.values()) {
                    int span = Math.max(c.delay(), 1);
                    if (c.limit() == null || (t < span - 1 && t != r.days - 1)) continue;
                    Map<String, Long> left = new HashMap<>();
                    for (int d = Math.max(0, t - span + 1); d <= t; d++) for (Way w : r.ways.values()) if (w.card() == c) left.put("units/" + w.key() + "/" + d, w.step().in());
                    line("credit/" + c.id() + "/" + t, left, c.limit(), false);
                }
            }
            for (int m = 0; m < months; m++) month(m);

            for (String asset : r.assets) {
                for (int t = 0; t < r.days; t++) {
                    String hold = "hold/" + asset + "/" + t;
                    open.add(hold);
                    Map<String, Long> left = negate(balance.get(asset + "/" + t));
                    left.put(hold, 1L);
                    if (t > 0) left.put("hold/" + asset + "/" + (t - 1), -1L);
                    line("balance/" + asset + "/" + t, left, t == 0 && asset.equals(r.cash) ? r.capital : 0, true);
                }
            }
            open.add("final");
            Map<String, Long> last = negate(balance.get("after"));
            last.put("final", 1L);
            last.put("hold/" + r.cash + "/" + (r.days - 1), -1L);
            line("final", last, 0, true);
        }

        void day(Way w, int t, Map<String, Map<String, Long>> balance) {
            Step s = w.step();
            String at = w.key() + "/" + t;
            String units = "units/" + at;
            String tx = "tx/" + at;
            limit(units, s.perDay() * s.max(), true);
            limit(tx, s.perDay(), true);
            line("min/" + at, Map.of(tx, s.min(), units, -1L), 0, false);
            line("max/" + at, Map.of(units, 1L, tx, -s.max()), 0, false);
            move(balance, s.from(), t + (w.card() == null ? 0 : w.card().delay()), units, -s.in());
            move(balance, s.to(), t + s.delay(), units, s.out());
            move(balance, s.to(), t + s.delay(), tx, -s.fee());

            Map<String, List<Benefit>> groups = new LinkedHashMap<>();
            for (Benefit b : w.benefits()) {
                long most = most(b, s);
                if (most <= 0) continue;
                String key = b.id() + "/" + at;
                String reward = "reward/" + key;
                String hits = "claimTx/" + key;
                String part = "claimUnits/" + key;
                limit(reward, s.perDay() * most, false);
                limit(hits, s.perDay(), true);
                limit(part, s.perDay() * s.max(), true);
                long least = Math.max(s.min(), (b.minAmount() + s.in() - 1) / s.in());
                line("claimMin/" + key, Map.of(hits, least, part, -1L), 0, false);
                line("claimMax/" + key, Map.of(part, 1L, hits, -s.max()), 0, false);
                line("claimTop/" + key, Map.of(reward, 1L, hits, -most), 0, false);
                if (b.kind().equals("rate")) line("claimRate/" + key, Map.of(reward, 10000L, part, -b.value() * s.in()), 0, false);
                if (b.kind().equals("remainder") && b.minAmount() % b.value() == 0) line("claimRest/" + key, Map.of(hits, b.minAmount(), reward, 1L, part, -s.in()), 0, false);
                move(balance, b.asset(), t + b.delay(), reward, 1);
                groups.computeIfAbsent(b.exclusive() == null ? "solo:" + b.id() : b.exclusive(), k -> new ArrayList<>()).add(b);
            }
            groups.forEach((g, members) -> {
                Map<String, Long> count = new HashMap<>(Map.of(tx, -1L));
                Map<String, Long> low = new HashMap<>(Map.of(tx, s.min(), units, -1L));
                Map<String, Long> high = new HashMap<>(Map.of(units, 1L, tx, -s.max()));
                for (Benefit b : members) {
                    String key = b.id() + "/" + at;
                    count.put("claimTx/" + key, 1L);
                    low.put("claimTx/" + key, -s.min());
                    low.put("claimUnits/" + key, 1L);
                    high.put("claimTx/" + key, s.max());
                    high.put("claimUnits/" + key, -1L);
                }
                line("groupTx/" + g + "/" + at, count, 0, false);
                line("plainMin/" + g + "/" + at, low, 0, false);
                line("plainMax/" + g + "/" + at, high, 0, false);
            });
        }

        void month(int m) {
            for (Step s : rules.steps) if (s.perMonth() != null) line("monthUnits/" + s.id() + "/" + m, over(m, "units/", w -> w.step() == s, 1), s.perMonth(), false);
            rules.pools.forEach((id, cap) -> {
                Map<String, Long> left = new HashMap<>();
                for (Benefit b : rules.benefits) if (id.equals(b.pool())) left.putAll(rewards(b, m, "reward/"));
                line("capGroup/" + id + "/" + m, left, cap, false);
            });
            for (Benefit b : rules.benefits) {
                Map<String, Long> left = rewards(b, m, "reward/");
                if (left.isEmpty()) continue;
                if (b.count() != null) line("count/" + b.id() + "/" + m, rewards(b, m, "claimTx/"), b.count(), false);
                if (b.perMonth() == null && b.needCard() == null) continue;
                long cap = b.perMonth() == null ? Long.MAX_VALUE : b.perMonth();
                if (b.needCard() != null) {
                    long sum = 0;
                    for (String v : left.keySet()) sum += top.get(v);
                    cap = Math.min(cap, sum);
                    long sure = rules.usual(b.needCard()) + (m == 0 ? num(rules.prior, b.needCard(), 0) : 0);
                    if (sure < b.needAmount()) {
                        if (m == 0) cap = 0;
                        else {
                            String key = b.needCard() + "/" + b.needAmount() + "/" + m;
                            limit("tier/" + key, 1, true);
                            Map<String, Long> spend = new HashMap<>();
                            for (Way w : rules.ways.values()) if (w.countsAsSpend() && w.card().id().equals(b.needCard())) spend.putAll(over(m - 1, "units/", x -> x == w, -w.step().in()));
                            spend.put("tier/" + key, b.needAmount());
                            line("spend/" + key, spend, rules.usual(b.needCard()), false);
                            left.put("tier/" + key, -cap);
                            cap = 0;
                        }
                    }
                }
                line("cap/" + b.id() + "/" + m, left, cap, false);
            }
        }

        Map<String, Long> over(int m, String prefix, java.util.function.Predicate<Way> pick, long value) {
            Map<String, Long> out = new HashMap<>();
            for (int t = m * rules.month; t < Math.min(rules.days, (m + 1) * rules.month); t++) for (Way w : rules.ways.values()) if (pick.test(w)) out.put(prefix + w.key() + "/" + t, value);
            return out;
        }

        Map<String, Long> rewards(Benefit b, int m, String prefix) {
            return over(m, prefix + b.id() + "/", w -> w.benefits().contains(b) && most(b, w.step()) > 0, 1);
        }

        static long most(Benefit b, Step s) {
            long amount = s.max() * s.in();
            if (amount < b.minAmount()) return 0;
            if (!b.kind().equals("remainder")) return b.forAmount(amount);
            long gcd = BigInteger.valueOf(s.in()).gcd(BigInteger.valueOf(b.value())).longValue();
            long r = Math.min(amount, b.value() - gcd);
            return b.perTx() == null ? r : Math.min(r, b.perTx());
        }

        void move(Map<String, Map<String, Long>> balance, String asset, int day, String variable, long amount) {
            if (day >= rules.days && !asset.equals(rules.cash)) return;
            balance.computeIfAbsent(day >= rules.days ? "after" : asset + "/" + day, k -> new HashMap<>()).merge(variable, amount, Long::sum);
        }

        void limit(String variable, long most, boolean integer) {
            top.put(variable, most);
            if (integer) whole.add(variable);
        }

        void line(String name, Map<String, Long> left, long right, boolean equal) {
            Map<String, BigInteger> big = new HashMap<>();
            left.forEach((k, v) -> big.put(k, BigInteger.valueOf(v)));
            lines.put(name, new Line(big, right, equal));
        }

        static Map<String, Long> negate(Map<String, Long> m) {
            Map<String, Long> out = new HashMap<>();
            if (m != null) m.forEach((k, v) -> out.put(k, -v));
            return out;
        }

        /** 증명 나무의 상한. 성립하지 않으면 null */
        BigInteger of(Map<String, Object> node, Map<String, long[]> narrowed) {
            if (node.containsKey("duals")) return leaf(obj(node.get("duals")), narrowed);
            String v = (String) node.get("split");
            if (!whole.contains(v)) return null;
            long at = num(node, "at", 0);
            long[] range = narrowed.getOrDefault(v, new long[] {0, top.get(v)});
            Map<String, long[]> low = new HashMap<>(narrowed);
            low.put(v, new long[] {range[0], Math.min(range[1], at)});
            Map<String, long[]> high = new HashMap<>(narrowed);
            high.put(v, new long[] {Math.max(range[0], at + 1), range[1]});
            BigInteger a = of(obj(node.get("low")), low);
            BigInteger b = of(obj(node.get("high")), high);
            return a == null || b == null ? null : a.max(b);
        }

        BigInteger leaf(Map<String, Object> duals, Map<String, long[]> narrowed) {
            BigInteger total = BigInteger.ZERO;
            Map<String, BigInteger> rest = new HashMap<>();
            rest.put("final", BigInteger.ONE.shiftLeft(SCALE));
            for (Map.Entry<String, Object> e : duals.entrySet()) {
                Line line = lines.get(e.getKey());
                BigInteger y = new BigInteger((String) e.getValue());
                if (line == null || (!line.equal() && y.signum() < 0)) return null;
                total = total.add(y.multiply(BigInteger.valueOf(line.right())));
                line.left().forEach((v, c) -> rest.merge(v, y.multiply(c).negate(), BigInteger::add));
            }
            // 이 갈래에 들어가는 정수가 없으면 이익도 없다.
            for (long[] r : narrowed.values()) if (r[0] > r[1]) return BigInteger.valueOf(Long.MIN_VALUE);
            for (Map.Entry<String, BigInteger> e : rest.entrySet()) {
                int sign = e.getValue().signum();
                if (sign == 0) continue;
                long[] r = narrowed.get(e.getKey());
                if (r == null && sign < 0) continue;
                if (r == null && open.contains(e.getKey())) return null;
                long worst = r == null ? top.get(e.getKey()) : sign > 0 ? r[1] : r[0];
                total = total.add(e.getValue().multiply(BigInteger.valueOf(worst)));
            }
            return total.shiftRight(SCALE).subtract(BigInteger.valueOf(rules.capital));
        }
    }

    // ---------- JSON ----------

    @SuppressWarnings("unchecked")
    static Map<String, Object> obj(Object o) {
        return (Map<String, Object>) o;
    }

    @SuppressWarnings("unchecked")
    static List<Object> list(Object o) {
        return (List<Object>) o;
    }

    static List<String> strings(Object o) {
        return o == null ? List.of() : list(o).stream().map(String.class::cast).toList();
    }

    static Long opt(Map<String, Object> m, String key) {
        return (Long) m.get(key);
    }

    static long num(Map<String, Object> m, String key, long missing) {
        Object v = m.get(key);
        return v == null ? missing : (Long) v;
    }

    /** 외부 라이브러리 없이 한 파일로 실행되도록 필요한 만큼만 만든 JSON 읽기. 숫자는 정수만 받는다. */
    static class Json {
        final String s;
        int i = 0;

        Json(String s) {
            this.s = s;
        }

        Object read() {
            skip();
            char c = s.charAt(i);
            if (c == '{') {
                Map<String, Object> m = new LinkedHashMap<>();
                i++;
                while (!end('}')) {
                    String k = (String) read();
                    skip();
                    expect(':');
                    m.put(k, read());
                }
                return m;
            }
            if (c == '[') {
                List<Object> l = new ArrayList<>();
                i++;
                while (!end(']')) l.add(read());
                return l;
            }
            if (c == '"') return text();
            int from = i;
            while (i < s.length() && ",]} \n\r\t:".indexOf(s.charAt(i)) < 0) i++;
            String word = s.substring(from, i);
            return switch (word) {
                case "null" -> null;
                case "true" -> true;
                case "false" -> false;
                default -> Long.valueOf(word);
            };
        }

        String text() {
            StringBuilder b = new StringBuilder();
            i++;
            while (s.charAt(i) != '"') {
                char c = s.charAt(i++);
                if (c == '\\') {
                    c = s.charAt(i++);
                    if (c == 'u') {
                        c = (char) Integer.parseInt(s.substring(i, i + 4), 16);
                        i += 4;
                    } else c = switch (c) {
                        case 'n' -> '\n';
                        case 't' -> '\t';
                        case 'r' -> '\r';
                        case 'b' -> '\b';
                        case 'f' -> '\f';
                        default -> c;
                    };
                }
                b.append(c);
            }
            i++;
            return b.toString();
        }

        boolean end(char close) {
            skip();
            if (s.charAt(i) == ',') {
                i++;
                skip();
            }
            if (s.charAt(i) != close) return false;
            i++;
            return true;
        }

        void expect(char c) {
            if (s.charAt(i++) != c) throw new IllegalArgumentException("JSON " + i + "번째 글자");
        }

        void skip() {
            while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++;
        }
    }
}
