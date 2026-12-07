import { describe, expect, it } from "vitest";

import {
  contentWords,
  lessonTerms,
  mentionsSource,
  nearDuplicate,
  shrinksTeaching,
  talksOnlyAboutCourse,
  teachingProblem,
} from "@/server/qa/teaching-content";

import {
  ODE_LESSON_TITLE,
  ODE_OBJECTIVE,
  ORDINARY_TEACHING,
  ORDINARY_WORD_USES,
  ORIGINAL_NARRATION,
  QA_FILLER,
  SETUP_FILLER,
} from "./fixtures/filler-narration";

const terms = lessonTerms([ODE_LESSON_TITLE, ODE_OBJECTIVE]);

describe("text that teaches nothing", () => {
  it("catches every line of filler QA wrote into the ODE course", () => {
    for (const text of QA_FILLER) {
      expect(teachingProblem(text, terms), text).not.toBeNull();
    }
  });

  it("catches the setup check's filler objective and description", () => {
    for (const text of SETUP_FILLER) {
      expect(teachingProblem(text, terms), text).not.toBeNull();
    }
  });

  it("never flags the real narration QA replaced, including a 'This lesson…' opening", () => {
    for (const text of ORIGINAL_NARRATION) {
      expect(teachingProblem(text, terms), text).toBeNull();
    }
  });

  it("leaves sources, references and prompts in their ordinary sense alone", () => {
    for (const text of ORDINARY_WORD_USES) {
      expect(teachingProblem(text, terms), text).toBeNull();
    }
  });

  it("leaves ordinary teaching alone, even with words like unit, class, subject, source or request", () => {
    const physics = lessonTerms(["Euler's Method for ODEs", "Linear PDEs", "Force and Motion"]);

    for (const text of ORDINARY_TEACHING) {
      expect(teachingProblem(text, physics), text).toBeNull();
    }
  });

  it("says why: talk about the source, or only talk about the course", () => {
    expect(teachingProblem("This course introduces ODEs, the subject named in the reference.", terms)).toBe("source_talk");
    expect(teachingProblem("ODEs are the subject of this course.", terms)).toBe("course_talk");
    expect(teachingProblem("", terms)).toBeNull();
  });

  it("needs the lesson's own words to see a sentence that only names the subject", () => {
    const spelledOut = "This course introduces ordinary differential equations (ODEs), its stated subject.";

    expect(talksOnlyAboutCourse(spelledOut, terms)).toBe(true);
    // Without knowing the subject, those words look like teaching.
    expect(talksOnlyAboutCourse(spelledOut)).toBe(false);
  });

  it("knows a title's acronym", () => {
    expect(terms.has("ode")).toBe(true);
    expect(lessonTerms(["Partial Differential Equations (PDEs)"]).has("pde")).toBe(true);
  });

  it("names a source only in the phrases learners should never hear", () => {
    expect(mentionsSource("The provided source identifies ODEs.")).toBe(true);
    expect(mentionsSource("The reference does not discuss limits.")).toBe(true);
    expect(mentionsSource("A source prompt requesting an ODE course.")).toBe(true);
    expect(mentionsSource("Heat flows from the source of heat.")).toBe(false);
    expect(mentionsSource("Pick a reference frame.")).toBe(false);
  });
});

describe("repetition and shrinking", () => {
  it("treats the same idea in other words as a duplicate only when nearly all words match", () => {
    expect(nearDuplicate("ODEs are the subject of this course.", "This course introduces ODEs, its stated subject.")).toBe(true);
    expect(
      nearDuplicate(
        "The derivative dT/dt measures how fast the drink's temperature changes at one instant.",
        "At one instant, the derivative dT/dt measures how fast the temperature of the drink changes.",
      ),
    ).toBe(true);
    // A long scene that builds on a short overview is not a repeat of it.
    expect(
      nearDuplicate(
        "The heat equation describes how temperature spreads through a rod over time.",
        "The heat equation u_t = k u_xx says the temperature at a point changes in proportion to how curved the temperature profile is there. Where the rod is hotter than its neighbours, it cools; where it is colder, it warms, so over time the temperature spreads out evenly along the rod.",
      ),
    ).toBe(false);
    // Neighbouring scenes on the same topic share words without repeating each other.
    expect(nearDuplicate(ORIGINAL_NARRATION[0], ORIGINAL_NARRATION[1])).toBe(false);
    expect(nearDuplicate(ORIGINAL_NARRATION[5], ORIGINAL_NARRATION[6])).toBe(false);
    expect(nearDuplicate("", "Anything.")).toBe(false);
  });

  it("spots a substantial text cut to a fraction of its length", () => {
    expect(shrinksTeaching(ORIGINAL_NARRATION[0], QA_FILLER[0])).toBe(true);
    expect(shrinksTeaching(ORIGINAL_NARRATION[0], ORIGINAL_NARRATION[1])).toBe(false);
    // Short texts can be rewritten freely.
    expect(shrinksTeaching("Next, the derivative.", "Next.")).toBe(false);
  });

  it("reads content words without stop words or course talk", () => {
    expect(contentWords("This course introduces the derivatives of functions.")).toEqual(["derivative", "function"]);
  });
});
