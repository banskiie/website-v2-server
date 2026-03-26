import { gql } from "graphql-tag"

export default gql`
  type TournamentSettings {
    hasEarlyBird: Boolean!
    hasFreeJersey: Boolean!
    hasGuidelines: Boolean!
    ticket: String!
    maxEntriesPerPlayer: Int!
  }

  type TournamentDates {
    registrationStart: DateTime!
    registrationEnd: DateTime!
    earlyBirdRegistrationEnd: DateTime
    earlyBirdPaymentEnd: DateTime
    registrationPaymentEnd: DateTime!
    tournamentStart: DateTime!
    tournamentEnd: DateTime!
  }

  type TournamentBanks {
    name: String!
    accountNumber: String!
    imageURL: String
  }

  type Tournament {
    _id: ID!
    name: String!
    settings: TournamentSettings!
    dates: TournamentDates!
    banks: [TournamentBanks!]
    isActive: Boolean!
    events: [Event]
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type TournamentConnection {
    total: Int!
    pages: Int!
    edges: [TournamentEdge!]!
    pageInfo: PageInfo!
  }

  type TournamentNode {
    _id: ID!
    name: String!
    hasEarlyBird: Boolean!
    hasFreeJersey: Boolean!
    hasGuidelines: Boolean!
    tournamentStart: DateTime!
    tournamentEnd: DateTime!
    eventCount: Int!
    isActive: Boolean!
  }

  type TournamentEdge {
    node: TournamentNode!
    cursor: String!
  }

  input CreateTournamentSettingsInput {
    hasEarlyBird: Boolean!
    hasFreeJersey: Boolean!
    hasGuidelines: Boolean!
    ticket: String!
    maxEntriesPerPlayer: Int!
  }

  input CreateTournamentDatesInput {
    registrationStart: DateTime!
    registrationEnd: DateTime!
    earlyBirdRegistrationEnd: DateTime
    earlyBirdPaymentEnd: DateTime
    registrationPaymentEnd: DateTime!
    tournamentStart: DateTime!
    tournamentEnd: DateTime!
  }

  input CreateTournamentBanksInput {
    name: String!
    accountNumber: String!
    imageURL: String
  }

  input CreateTournamentInput {
    name: String!
    settings: CreateTournamentSettingsInput!
    dates: CreateTournamentDatesInput!
    banks: [CreateTournamentBanksInput!]
  }

  input UpdateTournamentSettingsInput {
    hasEarlyBird: Boolean
    hasFreeJersey: Boolean
    hasGuidelines: Boolean!
    ticket: String
    maxEntriesPerPlayer: Int
  }

  input UpdateTournamentDatesInput {
    registrationStart: DateTime
    registrationEnd: DateTime
    earlyBirdRegistrationEnd: DateTime
    earlyBirdPaymentEnd: DateTime
    registrationPaymentEnd: DateTime
    tournamentStart: DateTime
    tournamentEnd: DateTime
  }

  input UpdateTournamentBanksInput {
    name: String
    accountNumber: String
    imageURL: String
  }

  input UpdateTournamentInput {
    _id: ID!
    name: String
    settings: UpdateTournamentSettingsInput
    dates: UpdateTournamentDatesInput
    banks: [UpdateTournamentBanksInput]
  }

  type PublicTournament {
    _id: ID!
    name: String!
    settings: TournamentSettings!
    dates: TournamentDates!
    banks: [TournamentBanks!]
    isActive: Boolean!
    events: [Event]
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  input BatchChangeTournamentStatusInput {
    _ids: [ID!]!
    isActive: Boolean!
  }

 type TournamentOption {
  label: String!
  value: ID!
  hasEarlyBird: Boolean
  hasFreeJersey: Boolean
  hasGuidelines: Boolean
  ticket: String
  maxEntriesPerPlayer: Int
  earlyBirdRegistrationEnd: DateTime
  earlyBirdPaymentEnd: DateTime
  registrationStart: DateTime!
  registrationEnd: DateTime!
  registrationPaymentEnd: DateTime!
  tournamentStart: DateTime!
  tournamentEnd: DateTime!
}

  type Query {
    tournament(_id: ID!): Tournament!
    tournaments(
      first: Int
      after: String
      search: String
      filter: [Filter]
      sort: Sort
    ): TournamentConnection!
    tournamentOptions: [TournamentOption!]!
    publicTournaments: [PublicTournament]
  }

  type Mutation {
    createTournament(input: CreateTournamentInput!): Response!
    updateTournament(input: UpdateTournamentInput!): Response!
    changeTournamentStatus(_id: ID!): Response!
    batchChangeTournamentStatus(
      input: BatchChangeTournamentStatusInput!
    ): Response!
    deleteTournament(_id: ID!): Response!
  }

  enum TournamentEventType {
    CREATE
    UPDATE
    DELETE
    BATCH_UPDATE
  }

  type TournamentEvent {
    type: TournamentEventType!
    tournament: TournamentNode
    tournaments: [TournamentNode]
  }

  type Subscription {
    tournamentChanged: TournamentEvent!
  }
`
