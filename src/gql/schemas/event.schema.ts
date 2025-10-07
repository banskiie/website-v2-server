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
    maxValidBirthday: DateTime
    minValidBirthday: DateTime
    tournament: Tournament!
    isDissolved: Boolean!
    isActive: Boolean!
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
    location: EventLocation!
    tournamentName: String!
    isDissolved: Boolean!
    isActive: Boolean!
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
    maxValidBirthday: DateTime
    minValidBirthday: DateTime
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
    maxValidBirthday: DateTime
    minValidBirthday: DateTime
    tournament: ID
    maxEntries: Int
    isDissolved: Boolean
    isActive: Boolean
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
  }

  type Mutation {
    createEvent(input: CreateEventInput!): Response!
    updateEvent(input: UpdateEventInput!): Response!
    deleteEvent(_id: ID!): Response!
  }

  enum EventEventType {
    CREATE
    UPDATE
    DELETE
  }

  type EventEvent {
    type: EventEventType!
    event: Event!
  }

  type Subscription {
    eventChanged: EventEvent!
  }
`
