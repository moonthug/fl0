// Stand-ins for the outside systems, so other packages can run real adapters in their tests.
export { fakePlan } from "./itsaplan/fake.test-helper.ts"
export { fakeHomeserver } from "./matrix/fake.test-helper.ts"
export { fakeRocketChat } from "./rocketchat/fake.test-helper.ts"
export { fakeChannel, type FakeChannel } from "./channels/fake.ts"
