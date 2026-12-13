const test = require("node:test");
const assert = require("node:assert/strict");
const { parse } = require("../../site/js/hevy");

test("isolates exercises and actual sets from surrounding text and quoted targets", () => {
  const result = parse('Yesterday:\nSet 1: 100 kg x 5\r\n Logged with hevyapp.com \r\n\r\nPause Squat (Barbell)\n"Next: 55 x 5"\n' +
    'SET 1 : 42,5 KG × 4 [Warm-up]\nFelt easy\nSet 2: 50 kg x 3 @ 8,5 RPE\n' +
    'Custom Carry\nSet 1: 20 lb - 45m\nPull Up\nSet 1: 6 reps [Failure]\nTomorrow: 7 reps');
  assert.deepEqual(result, { status: "parsed", exercises: [
    { name: "Pause Squat (Barbell)", sets: [{ number: 1, weight: 42.5, weightUnit: "kg", reps: 4, type: "warm-up" },
      { number: 2, weight: 50, weightUnit: "kg", reps: 3, rpe: 8.5 }] },
    { name: "Custom Carry", sets: [{ number: 1, weight: 20, weightUnit: "lb", distance: 45, distanceUnit: "m" }] },
    { name: "Pull Up", sets: [{ number: 1, reps: 6, type: "failure" }] }
  ] });
});

test("keeps unfamiliar set syntax verbatim without guessing units or reps", () => {
  const result = parse("Deadlift\nSet 1: 90 kg x 2 [Drop]\nNew exercise\nSet 1: 10 kg x 5 each side");
  assert.equal(result.status, "partial");
  assert.deepEqual(result.exercises[1], { name: "New exercise", sets: [{ raw: "Set 1: 10 kg x 5 each side" }] });
  assert.equal(parse("Logged with hevyapp.com\nDifferent export").status, "unparsed");
  assert.equal(parse("Strength today: 70 kg x 3"), null);
});
