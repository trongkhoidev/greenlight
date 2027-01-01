//! Runs the two committed modules with plans written into their slots, the way
//! the browser does. Rebuild the modules after changing the engine.
use greenlight_core::{run_suite, sha256, Hash, SuiteError, SuiteReport, MAX_FUEL};
use guided_engine::{check, generate, solve};

const SUITE: &[u8] = include_bytes!("../../../wasm/guided_suite.wasm");
const SOLUTION: &[u8] = include_bytes!("../../../wasm/guided_solution.wasm");

type Bytes = Vec<u8>;

fn uint(mut value: u64) -> Bytes {
    let mut out = vec![];
    while value > 127 {
        out.push(value as u8 | 128);
        value >>= 7;
    }
    out.push(value as u8);
    out
}
fn int(value: i64) -> Bytes {
    uint(((value << 1) ^ (value >> 63)) as u64)
}
/// A count, then the entries.
fn many(entries: &[Bytes]) -> Bytes {
    [uint(entries.len() as u64), entries.concat()].concat()
}

// Formulas, without the closing zero.
const ITEM: u8 = 7;
const ADD: u8 = 10;
const SUB: u8 = 11;
const MUL: u8 = 12;
const DIV: u8 = 13;
const MIN: u8 = 14;
const MAX: u8 = 15;
fn lit(value: i64) -> Bytes {
    [vec![1], int(value)].concat()
}
fn num(field: u8) -> Bytes {
    vec![2, field]
}
fn sum(field: u8) -> Bytes {
    vec![3, field]
}
fn count(field: u8) -> Bytes {
    vec![4, field]
}
fn smallest(field: u8) -> Bytes {
    vec![5, field]
}
fn largest(field: u8) -> Bytes {
    vec![6, field]
}
fn item() -> Bytes {
    vec![ITEM]
}
fn op(code: u8, left: Bytes, right: Bytes) -> Bytes {
    [left, right, vec![code]].concat()
}
fn end(expr: Bytes) -> Bytes {
    [expr, vec![0]].concat()
}

const LT: u8 = 0;
const LE: u8 = 1;
const GT: u8 = 2;
const GE: u8 = 3;
const NE: u8 = 5;
const DOWN: u8 = 0;
const UP: u8 = 1;
const NEAREST: u8 = 2;

fn range(min: i64, max: i64) -> Bytes {
    [int(min), int(max)].concat()
}
fn items(min: i64, max: i64, fewest: u64, most: u64) -> Bytes {
    [range(min, max), uint(fewest), uint(most)].concat()
}
fn number_field(min: i64, max: i64) -> Bytes {
    [vec![0], range(min, max)].concat()
}
fn list_field(min: i64, max: i64, fewest: u64, most: u64) -> Bytes {
    [vec![1], items(min, max, fewest, most)].concat()
}

type Rule = (Vec<(u8, Bytes, Bytes)>, Bytes);

fn number_answer(round: u8, rules: &[Rule], otherwise: Bytes) -> Bytes {
    let rules: Vec<Bytes> = rules
        .iter()
        .map(|(when, then)| {
            let when: Vec<Bytes> = when
                .iter()
                .map(|(op, l, r)| [vec![*op], end(l.clone()), end(r.clone())].concat())
                .collect();
            [many(&when), end(then.clone())].concat()
        })
        .collect();
    [vec![0, round], many(&rules), end(otherwise)].concat()
}

#[derive(Clone, Default)]
struct List {
    from: u8,
    keep: Vec<(u8, Bytes)>,
    change: Option<(Bytes, u8)>,
    unique: bool,
    order: u8,
    first: Option<Bytes>,
}

impl List {
    fn answer(&self) -> Bytes {
        let keep: Vec<Bytes> =
            self.keep.iter().map(|(op, than)| [vec![*op], end(than.clone())].concat()).collect();
        let change = match &self.change {
            Some((to, round)) => [vec![1], end(to.clone()), vec![*round]].concat(),
            None => vec![0],
        };
        let first = match &self.first {
            Some(first) => [vec![1], end(first.clone())].concat(),
            None => vec![0],
        };
        let flags = vec![u8::from(self.unique), self.order];
        [vec![1, self.from], many(&keep), change, flags, first].concat()
    }
}

fn split_answer(total: u8, weights: u8) -> Bytes {
    vec![2, total, weights]
}

/// A case narrows fields: each entry is a field number and its new range.
fn plan(fields: &[Bytes], answer: Bytes, cases: &[Vec<(u8, Bytes)>]) -> Bytes {
    let cases: Vec<Bytes> = cases
        .iter()
        .map(|case| {
            let entries: Vec<Bytes> =
                case.iter().map(|(field, spec)| [vec![*field], spec.clone()].concat()).collect();
            many(&entries)
        })
        .collect();
    // The engine never reads the text that ends a plan.
    [many(fields), answer, many(&cases), b"\x04text".to_vec()].concat()
}

fn positions(haystack: &[u8], needle: &[u8]) -> Vec<usize> {
    haystack.windows(needle.len()).enumerate().filter(|(_, w)| *w == needle).map(|w| w.0).collect()
}

fn patch(wasm: &[u8], magic: &[u8], data: &[u8]) -> Bytes {
    let at = positions(wasm, magic);
    assert_eq!(at.len(), 1);
    let mut out = wasm.to_vec();
    out[at[0] + magic.len()..][..data.len()].copy_from_slice(data);
    out
}

fn with_plan(wasm: &[u8], plan: &[u8]) -> Bytes {
    assert!(plan.len() <= 4086);
    patch(wasm, b"GLPLAN01", &[&(plan.len() as u16).to_le_bytes(), plan].concat())
}

fn memoriser(plan: &[u8], cases: u8, seed: &Hash) -> Bytes {
    patch(&with_plan(SOLUTION, plan), b"GLMEMO01", &[&[cases], &seed[..]].concat())
}

fn seed(number: u8) -> Hash {
    sha256(&[&[number]])
}

fn run(suite: &[u8], solution: &[u8], number: u8) -> Result<SuiteReport, SuiteError> {
    run_suite(&with_plan(SUITE, suite), &with_plan(SOLUTION, solution), &seed(number), 32, MAX_FUEL)
}

fn passes(plan: &[u8]) {
    for number in 0..50 {
        run(plan, plan, number).unwrap_or_else(|error| panic!("seed {number}: {error:?}"));
    }
}

fn rejects(right: &[u8], wrong: &[u8]) {
    let result = run(right, wrong, 1);
    assert!(matches!(result, Err(SuiteError::Rejected { .. })), "{result:?}");
}

fn words(values: &[i64]) -> Bytes {
    values.iter().flat_map(|v| v.to_le_bytes()).collect()
}
fn numbers(bytes: &[u8]) -> Vec<i64> {
    assert_eq!(bytes.len() % 8, 0);
    bytes.chunks(8).map(|c| i64::from_le_bytes(c.try_into().unwrap())).collect()
}

fn answer(plan: &[u8], input: &[i64]) -> Vec<i64> {
    let (input, mut out) = (words(input), [0; 1024]);
    let len = solve(plan, &input, &mut out);
    assert!(check(plan, &input, &out[..len]));
    numbers(&out[..len])
}

fn drawn(plan: &[u8], seed: &Hash, case: i32) -> Vec<i64> {
    let mut out = [0; 8192];
    let len = generate(plan, seed, case, &mut out);
    numbers(&out[..len])
}

fn number_plan(rules: &[Rule], round: u8) -> Bytes {
    let fields = [
        number_field(-20, 20),
        number_field(-20, 20),
        list_field(-9, 9, 0, 10),
        number_field(1, 9),
    ];
    let otherwise = op(DIV, op(ADD, num(0), num(1)), num(3));
    let cases = [
        vec![(0, range(5, 5)), (1, range(-1, -1))],
        vec![(2, items(-9, 9, 0, 0))],
        vec![(2, items(9, 9, 10, 10))],
    ];
    plan(&fields, number_answer(round, rules, otherwise), &cases)
}

fn rules(first: u8) -> Vec<Rule> {
    vec![
        (vec![(first, num(0), lit(5)), (LT, num(1), lit(0))], op(MUL, num(0), num(1))),
        (
            vec![(GT, sum(2), op(MUL, count(2), lit(4)))],
            op(SUB, op(MAX, num(0), num(1)), op(DIV, sum(2), lit(3))),
        ),
        // Dividing by the count is only safe because the first condition fails on an empty list.
        (
            vec![(NE, count(2), lit(0)), (GE, op(DIV, sum(2), count(2)), lit(1))],
            op(ADD, largest(2), smallest(2)),
        ),
    ]
}

fn tidy() -> List {
    List {
        from: 0,
        keep: vec![(GE, num(1))],
        change: Some((op(DIV, op(MUL, item(), lit(3)), lit(2)), NEAREST)),
        unique: true,
        order: 1,
        first: Some(num(2)),
    }
}

fn list_plan(list: &List) -> Bytes {
    let fields = [list_field(-6, 6, 0, 20), number_field(-6, 0), number_field(0, 25)];
    let cases = [vec![(0, items(-6, 6, 0, 0))], vec![(0, items(2, 2, 7, 7)), (2, range(9, 9))]];
    plan(&fields, list.answer(), &cases)
}

fn split_fields() -> [Bytes; 2] {
    [number_field(0, 1_000_000_000_000), list_field(1, 1000, 1, 12)]
}

fn split_plan(answer: Bytes) -> Bytes {
    let cases = [vec![(0, range(0, 0))], vec![(0, range(100, 100)), (1, items(1, 1, 3, 3))]];
    plan(&split_fields(), answer, &cases)
}

#[test]
fn every_kind_of_answer_passes() {
    for round in [DOWN, UP, NEAREST] {
        passes(&number_plan(&rules(GE), round));
    }
    passes(&list_plan(&tidy()));
    passes(&list_plan(&List { from: 0, order: 2, ..List::default() }));
    passes(&split_plan(split_answer(0, 1)));
}

#[test]
fn wrong_plans_are_rejected() {
    let right = number_plan(&rules(GE), NEAREST);
    rejects(&right, &number_plan(&rules(GE)[1..], NEAREST));
    rejects(&right, &number_plan(&rules(GT), NEAREST));
    rejects(&right, &number_plan(&rules(GE), DOWN));
    rejects(&right, &number_plan(&rules(GE), UP));

    let right = list_plan(&tidy());
    rejects(&right, &list_plan(&List { unique: false, ..tidy() }));
    rejects(&right, &list_plan(&List { order: 0, ..tidy() }));
    rejects(&right, &list_plan(&List { order: 2, ..tidy() }));
    rejects(&right, &list_plan(&List { first: None, ..tidy() }));
    rejects(&right, &list_plan(&List { keep: vec![(GT, num(1))], ..tidy() }));

    // Rounding every share down: a list made from the weights does exactly that.
    let floored = List {
        from: 1,
        change: Some((op(DIV, op(MUL, item(), num(0)), sum(1)), DOWN)),
        ..List::default()
    };
    rejects(&split_plan(split_answer(0, 1)), &split_plan(floored.answer()));
}

#[test]
fn plan_cases_narrow_some_fields_and_the_rest_are_random() {
    let fields = [number_field(1, 1000), list_field(1, 50, 1, 5)];
    let cases = [
        vec![(0, range(7, 7))],
        vec![(1, items(1, 50, 0, 0))],
        vec![(0, range(-3, -3)), (1, items(9, 9, 3, 3))],
    ];
    let plan = plan(&fields, number_answer(DOWN, &[], num(0)), &cases);
    let s = seed(0);
    let first = drawn(&plan, &s, 0);
    assert_eq!(first[0], 7);
    assert!((1..=5).contains(&first[1]));
    assert_eq!(first.len(), 2 + first[1] as usize);
    assert_eq!(drawn(&plan, &s, 1)[1..], [0]);
    assert_eq!(drawn(&plan, &s, 2), [-3, 3, 9, 9, 9]);

    let random: Vec<_> = (3..32).map(|case| drawn(&plan, &s, case)).collect();
    for input in &random {
        assert!((1..=1000).contains(&input[0]) && (1..=5).contains(&input[1]));
        assert!(input[2..].iter().all(|v| (1..=50).contains(v)));
    }
    assert!(random.windows(2).all(|pair| pair[0] != pair[1]));
    assert_ne!(drawn(&plan, &seed(1), 3), random[0]);
}

#[test]
fn rounding_and_negative_numbers_match_hand_work() {
    let value = |expr: Bytes, round: u8, x: i64| {
        let fields = [number_field(-20, 20), number_field(-20, 20)];
        let plan = plan(&fields, number_answer(round, &[], expr), &[]);
        answer(&plan, &[x, 2])[0]
    };
    let all = |expr: Bytes, x| [DOWN, UP, NEAREST].map(|round| value(expr.clone(), round, x));
    let (x, y) = (|| num(0), || num(1));

    assert_eq!(all(op(DIV, x(), y()), -7), [-4, -3, -3]);
    assert_eq!(all(op(DIV, x(), y()), 7), [3, 4, 4]);
    assert_eq!(all(op(DIV, x(), lit(-2)), 7), [-4, -3, -3]);
    assert_eq!(all(op(DIV, x(), lit(3)), -5), [-2, -1, -2]);
    assert_eq!(all(op(DIV, x(), lit(3)), -4), [-2, -1, -1]);
    assert_eq!(all(op(DIV, x(), y()), -8), [-4, -4, -4]);
    // Two divided by minus seven thirds is minus six sevenths.
    assert_eq!(all(op(DIV, y(), op(DIV, x(), lit(3))), -7), [-1, 0, -1]);
    // Nothing is rounded on the way: three thirds of minus seven is minus seven.
    let third = || op(DIV, x(), lit(3));
    assert_eq!(all(op(ADD, op(ADD, third(), third()), third()), -7), [-7, -7, -7]);
    assert_eq!(value(op(SUB, x(), op(MUL, y(), lit(3))), DOWN, -7), -13);
    assert_eq!(value(op(MIN, x(), y()), DOWN, -7), -7);
    assert_eq!(value(op(MAX, x(), y()), DOWN, -7), 2);
    // 16 and 17 round in the middle of a formula.
    let half = |code: u8| [op(DIV, x(), y()), vec![code]].concat();
    assert_eq!(value(op(MUL, half(16), y()), DOWN, -7), -8);
    assert_eq!(value(op(MUL, half(17), y()), DOWN, -7), -6);

    // Each comparison on less, equal and greater.
    let holds = |code: u8| {
        [4, 5, 6].map(|x| {
            let rule = (vec![(code, num(0), lit(5))], lit(1));
            answer(&plan(&[number_field(0, 9)], number_answer(DOWN, &[rule], lit(0)), &[]), &[x])[0]
        })
    };
    let table = [LT, LE, GT, GE, 4, NE].map(holds);
    assert_eq!(table, [[1, 0, 0], [1, 1, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0], [1, 0, 1]]);
}

#[test]
fn lists_and_empty_lists() {
    let listed = list_plan(&tidy());
    // Keep at least -2, times three halves, no repeats, low to high, first three.
    assert_eq!(answer(&listed, &[6, 4, -2, 1, -6, 4, 0, -2, 3]), [3, -3, 0, 2]);
    assert_eq!(answer(&listed, &[0, -2, 3]), [0]);
    assert_eq!(answer(&listed, &[2, 1, 2, -6, 0]), [0]);

    let fields = [list_field(-5, 5, 0, 0)];
    for expr in [sum(0), count(0)] {
        let empty = plan(&fields, number_answer(DOWN, &[], expr), &[]);
        assert_eq!(answer(&empty, &[0]), [0]);
        passes(&empty);
    }
    passes(&plan(&fields, List { order: 1, ..List::default() }.answer(), &[]));
    let split = plan(&[number_field(0, 0), list_field(1, 5, 0, 0)], split_answer(0, 1), &[]);
    let mut out = [0; 64];
    assert_eq!(solve(&split, &words(&[0, 0]), &mut out), 8);
    assert!(check(&split, &words(&[0, 0]), &words(&[0])));
}

#[test]
fn a_memorised_run_fails_on_another_seed() {
    let fields = [number_field(1, 1000), number_field(1, 1000)];
    let plan = plan(&fields, number_answer(DOWN, &[], op(ADD, num(0), num(1))), &[]);
    let suite = with_plan(SUITE, &plan);
    let run = |solution: &[u8], seed: &Hash| run_suite(&suite, solution, seed, 32, MAX_FUEL);

    assert!(run(&memoriser(&plan, 32, &seed(1)), &seed(1)).is_ok());
    let failed = |case| Err(SuiteError::Rejected { case });
    assert_eq!(run(&memoriser(&plan, 32, &seed(1)), &seed(2)), failed(0));
    assert_eq!(run(&memoriser(&plan, 5, &seed(1)), &seed(1)), failed(5));
}

#[test]
fn hostile_split_outputs_are_refused() {
    let plan = split_plan(split_answer(0, 1));
    let input = words(&[100, 3, 1, 1, 1]);
    let accepts = |output: &[i64]| check(&plan, &input, &words(output));

    assert_eq!(answer(&plan, &[100, 3, 1, 1, 1]), [3, 33, 33, 34]);
    assert!(accepts(&[3, 34, 33, 33]) && accepts(&[3, 33, 34, 33]));
    assert!(!accepts(&[3, 34, 34, 32]));
    assert!(!accepts(&[3, 33, 33, 33]));
    assert!(!accepts(&[3, 34, 34, 34]));
    assert!(!accepts(&[3, i64::MAX, 33, 33]));
    assert!(!accepts(&[3, -34, 101, 33]));
    // These add up to 100 if the sum is allowed to wrap.
    assert!(!accepts(&[3, i64::MIN, i64::MIN, 100]));
    assert!(!accepts(&[3, i64::MAX, i64::MAX, 102]));
    assert!(!accepts(&[2, 34, 33, 33]));
    assert!(!accepts(&[3, 50, 50]));
    assert!(!accepts(&[3, 34, 33, 33, 0]));
    assert!(!accepts(&[]));
    let right = words(&[3, 34, 33, 33]);
    assert!(!check(&plan, &input, &right[..31]));
    assert!(!check(&plan, &input, &[&right[..], &[0]].concat()));
}

#[test]
fn an_empty_slot_is_a_bad_suite() {
    let plan = split_plan(split_answer(0, 1));
    let solution = with_plan(SOLUTION, &plan);
    assert_eq!(run_suite(SUITE, &solution, &seed(0), 1, MAX_FUEL), Err(SuiteError::BadSuite));
}

/// The id and the bytes of every section.
fn sections(wasm: &[u8]) -> Vec<(u8, std::ops::Range<usize>)> {
    let (mut at, mut out) = (8, vec![]);
    while at < wasm.len() {
        let id = wasm[at];
        let (mut len, mut shift) = (0, 0);
        loop {
            at += 1;
            len |= usize::from(wasm[at] & 127) << shift;
            shift += 7;
            if wasm[at] < 128 {
                break;
            }
        }
        at += 1;
        out.push((id, at..at + len));
        at += len;
    }
    out
}

#[test]
fn modules_are_small_have_no_imports_and_hold_whole_slots() {
    assert!(SUITE.len() < 9 * 1024, "{}", SUITE.len());
    assert!(SOLUTION.len() <= 16 * 1024, "{}", SOLUTION.len());
    for (wasm, slots) in [
        (SUITE, &[(b"GLPLAN01", 4096)][..]),
        (SOLUTION, &[(b"GLPLAN01", 4096), (b"GLMEMO01", 41)][..]),
    ] {
        let sections = sections(wasm);
        assert!(sections.iter().all(|(id, _)| *id != 2), "imports");
        let data = &sections.iter().find(|(id, _)| *id == 11).unwrap().1;
        for &(magic, len) in slots {
            let at = positions(wasm, magic);
            assert_eq!(at.len(), 1);
            assert!(data.start < at[0] && at[0] + len <= data.end);
            assert!(wasm[at[0] + 8..at[0] + len].iter().all(|byte| *byte == 0));
        }
    }
}

#[test]
fn the_largest_plans_stay_inside_the_fuel_limit() {
    let fields: Vec<Bytes> = (0..6).map(|_| list_field(-1000, 1000, 100, 100)).collect();
    let total = || (1..6).fold(sum(0), |all, field| op(ADD, all, sum(field)));

    // Six rules, each summing every list, and none of the first five holds.
    let mut rules: Vec<Rule> =
        (0..5).map(|_| (vec![(GT, total(), lit(1_000_000))], lit(0))).collect();
    rules.push((vec![(LE, smallest(0), largest(5))], op(DIV, total(), count(1))));
    let number = number_answer(NEAREST, &rules, lit(0));

    let list = List {
        from: 0,
        keep: (1..6).map(|field| (GE, op(SUB, smallest(field), lit(1000)))).collect(),
        change: Some((op(DIV, op(ADD, item(), sum(1)), lit(1)), DOWN)),
        unique: true,
        order: 2,
        first: Some(count(5)),
    }
    .answer();

    for answer in [number, list] {
        // Pad the text so that the plan fills the slot.
        let mut plan = plan(&fields, answer, &[]);
        plan.resize(4086, b'x');
        let report = run(&plan, &plan, 0).unwrap();
        println!("solution fuel {}", report.max_fuel);
    }

    let fields = [number_field(1 << 40, 1 << 40), list_field(1, 10_000, 100, 100)];
    let plan = plan(&fields, split_answer(0, 1), &[]);
    println!("split fuel {}", run(&plan, &plan, 0).unwrap().max_fuel);
}
