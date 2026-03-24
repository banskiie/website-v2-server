import { gql } from "graphql-tag"

export default gql`
  enum EventGender {
    MALE
    FEMALE
    MIXED
  }

  enum EventType {
    SINGLES
    DOUBLES
  }

  enum EventLocation {
    LOCAL
    NATIONAL
    MINDANAO
    INTERNATIONAL
  }

  enum EventCurrency {
    PHP
    USD
  }

  type Event {
    _id: ID!
    name: String!
    gender: EventGender!
    type: EventType!
    maxEntries: Int!
    pricePerPlayer: Float!
    earlyBirdPricePerPlayer: Float
    currency: EventCurrency!
    location: EventLocation!
    maxAge: Int
    minAge: Int
    tournament: Tournament!
    isDissolved: Boolean!
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type EventConnection {
    total: Int!
    pages: Int!
    edges: [EventEdge!]!
    pageInfo: PageInfo!
  }

  type EventNode {
    _id: ID!
    name: String!
    gender: EventGender!
    type: EventType!
    tournamentName: String!
    isDissolved: Boolean!
  }

  type EventEdge {
    node: EventNode!
    cursor: String!
  }

  input CreateEventInput {
    name: String!
    gender: EventGender!
    type: EventType!
    pricePerPlayer: Float!
    earlyBirdPricePerPlayer: Float
    currency: EventCurrency!
    location: EventLocation!
    maxAge: Int
    minAge: Int
    tournament: ID!
    maxEntries: Int!
    isDissolved: Boolean
  }

  input UpdateEventInput {
    _id: ID!
    name: String
    gender: EventGender
    type: EventType
    pricePerPlayer: Float
    earlyBirdPricePerPlayer: Float
    currency: EventCurrency
    location: EventLocation
    maxAge: Int
    minAge: Int
    tournament: ID
    maxEntries: Int
    isDissolved: Boolean
  }

  input BatchChangeEventDissolveStatusInput {
    _ids: [ID!]!
    isDissolved: Boolean!
  }

  type ExtendedEventOption {
    label: String!
    value: ID!
    type: EventType!
    gender: EventGender!
    pricePerPlayer: Float!
    earlyBirdPricePerPlayer: Float
    maxEntries: Int
  }

  type Query {
    event(_id: ID!): Event!
    events(
      first: Int
      after: String
      search: String
      filter: [Filter]
      sort: Sort
    ): EventConnection!
    eventOptions: [Option!]!
    eventOptionsByTournament(tournamentId: ID!): [ExtendedEventOption!]!
  }

  type Mutation {
    createEvent(input: CreateEventInput!): Response!
    updateEvent(input: UpdateEventInput!): Response!
    changeEventDissolveStatus(_id: ID!): Response!
    batchChangeEventDissolveStatus(
      input: BatchChangeEventDissolveStatusInput!
    ): Response!
    deleteEvent(_id: ID!): Response!
  }

  enum EventEventType {
    CREATE
    UPDATE
    DELETE
    BATCH_UPDATE
  }

  type EventEvent {
    type: EventEventType!
    event: EventNode
    events: [EventNode]
  }

  type Subscription {
    eventChanged: EventEvent!
  }
`