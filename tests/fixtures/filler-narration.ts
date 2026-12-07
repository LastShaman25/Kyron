// Real text from QA run records (Dec 7, 2026): the filler QA's revision agent
// wrote into "Introduction to Ordinary Differential Equations", the narration
// it replaced, and what the setup check wrote. Used to tune the rules in
// server/qa/teaching-content.ts.

export const ODE_LESSON_TITLE = "Introduction to Ordinary Differential Equations";
export const ODE_OBJECTIVE = "Identify ordinary differential equations as the subject of this course.";

export const QA_FILLER = [
  "This course introduces ODEs, its stated subject.",
  "This lesson introduces ODEs, the subject of the course.",
  "ODEs are the subject this course introduces.",
  "What subject does this course introduce?",
  "The provided course reference identifies ODEs as the subject of this course but does not explain the symbols T(t) or dT/dt.",
  "This course introduces ODEs, the subject named in the reference.",
  "ODEs are the subject of this course.",
  "This course introduces ordinary differential equations (ODEs), its stated subject.",
  "The provided source identifies ordinary differential equations as the subject of this course but does not define the notation dy/dt.",
];

// What the setup check wrote into the course setup.
export const SETUP_FILLER = [
  "Identify ordinary differential equations as the subject of this course.",
  "A source prompt requesting an ODE course for sophomore students; it does not specify ODE concepts or provide instructional content.",
];

// The narration QA replaced: real teaching, which must never be flagged.
export const ORIGINAL_NARRATION = [
  "Next is the difference quotient, written ΔT/Δt. This is the average change in temperature over a finite time interval: ΔT is the change in temperature, and Δt is the change in time. It does not describe what happens at a single instant; it compares two measured times and tells you the average change per unit time between them.",
  "The limit definition of the derivative refines that idea. As the time interval gets smaller and smaller, the difference quotient approaches a limiting value, and that limit is the derivative dT/dt. In graph terms, this same quantity is the slope of the tangent line, the line that just matches the curve at one point without using a wider interval.",
  "That limiting slope is called the instantaneous rate of change, which means the derivative captures the local behavior of the model at one time rather than across a span of time. That distinction is what makes derivatives useful when you want to study how a cooling drink is behaving at a particular moment.",
  "How does the meaning of dT/dt differ from the meaning of T(t) in a cooling-drink model?",
  "T(t) is the drink’s temperature at time t, so it gives the actual value of the temperature. dT/dt is the rate at which that temperature is changing at time t. In a cooling model, T(t) might be high at first and lower later, while dT/dt is usually negative because the drink is cooling down. So one tells the state of the system, and the other tells how fast that state is changing.",
  "A useful place to start is the notation dy/dt. This is a derivative term, which means it represents the derivative of y with respect to t. The symbol y is the unknown function, and the d/dt part shows that we are looking at how that function changes as t changes.",
  "A differential equation is an equation that includes an unknown function and at least one derivative of that function. In other words, the equation is not just listing values; it is written to relate the function to a change described by a derivative term. That structure is what distinguishes it from an ordinary algebraic formula for y alone.",
  "An ordinary differential equation, or ODE, is a differential equation in which every derivative is taken with respect to one independent variable. If the variable is t, then the equation stays within that single changing quantity. The order of the differential equation is set by the highest derivative that appears, so a first-order equation has first derivatives only, while a second-order equation includes a second derivative.",
  "This lesson builds the shift from reading a quantity at a specific time to reading a rule for how that quantity changes. In the setting of cooling drinks and other changing systems, you will first distinguish a recorded value from a rate of change, then see how that rate appears in derivative notation, and then use that structure to recognize ordinary differential equations.",
  "The term \\(dy/dt\\) adds the rate of change of \\(y\\). It tells how fast \\(y\\) is increasing or decreasing with respect to \\(t\\), not just what \\(y\\) is at one moment. In an ordinary differential equation, this means the equation describes the relationship between a quantity and its change over time. So instead of only giving a value for \\(y\\), the equation also gives information about the behavior of \\(y\\).",
  "Now move one step beyond naming an ordinary differential equation and look at the structures that let you read it. An initial value problem pairs a differential equation with a specified starting condition, usually written with a value at one chosen input. That starting condition does not replace the equation; it pins down which member of the family you are studying.",
];

// Real teaching that names sources, references or prompts in their ordinary sense.
export const ORDINARY_WORD_USES = [
  "Heat flows from the source of heat toward the colder end of the rod.",
  "Choose a reference frame that moves with the fluid, so the observer sees the flow stand still.",
  "Write the prompt so Copilot knows the decision, the options and the evidence you want it to weigh.",
  "In this lesson you'll learn how to read a cooling curve and estimate its rate of change.",
  // From a course about QA itself, where source documents are the topic.
  "The write path for lesson fixes is `update_lesson_activity`, and the source materials treat it as a one-scene-or-one-field write path rather than a broad replacement tool.",
  "Sensitivity, or true positive rate, is how often the harness catches seeded defects that are actually present; phase 2 uses real source documents plus seeded problems to measure that.",
];

// Ordinary teaching the review found the first rules flagged (Dec 7, 2026).
export const ORDINARY_TEACHING = [
  "The unit of force is the newton.",
  "What is the unit of force?",
  "The class defines the object's fields and methods.",
  "The module exports two functions you can import.",
  "The server reads the user's request and sends back a response.",
  "The reference does not take ownership of the value.",
  "The source provides a constant 5 V to the circuit.",
  "Subject + verb agree in number",
  "Identify the subject in this sentence.",
  "In this lesson, you'll apply Euler's method to approximate solutions of ODEs and see how step size affects error.",
  "Using what you learned in this lesson, explain why u_t = a(x)u_xx + b(x)u is linear even though its coefficients depend on x and it is second order.",
];
