import {
  Body,
  pixelBasedPreset,
  Tailwind,
  Img,
  Html,
  Head,
  Heading,
  Container,
  Font,
  Section,
  Text,
  Hr,
  Row,
  Column,
  Link,
} from "@react-email/components"
import { endOfDay, format } from "date-fns"

const ApprovedEmail = ({
  entry,
  event,
  tournament,
  entryEventAmountDetails,
}: {
  entry?: any
  event?: any
  tournament?: any
  entryEventAmountDetails?: any
}) => {
  const hasPlayer2 =
    entry?.player2Entry && event?.type === "DOUBLES" ? true : false

  return (
    <Tailwind
      config={{
        presets: [pixelBasedPreset],
        theme: {
          extend: {
            colors: {
              brand: "black",
              primary: "#facc16",
              link: "#3b82f6",
            },
          },
        },
      }}
    >
      <Html lang="en" className="bg-white">
        <Head>
          <Font
            fontFamily="Roboto"
            fallbackFontFamily="Verdana"
            webFont={{
              url: "https://fonts.gstatic.com/s/roboto/v27/KFOmCnqEu92Fr1Mu4mxKKTU1Kg.woff2",
              format: "woff2",
            }}
            fontWeight={400}
            fontStyle="normal"
          />
        </Head>
        <Body className="bg-gray-200 p-1">
          <Container className="bg-slate-50 max-w-[640px]">
            <Section className="text-center bg-primary/20 p-4 w-[640px]">
              <Img
                src="https://laundry-job-order.vercel.app/images/sportscenterlogo_emailsignature_black.png"
                alt="C-ONE Badminton Challenge"
                className="block w-full max-w-[280px] mx-auto object-contain"
              />
            </Section>
            <Section className="p-5 gap-4 flex flex-col">
              <Section className="text-center">
                <Row>
                  <span className="text-2xl font-bold mb-2">
                    Registration Approved
                  </span>
                </Row>
                <Row>
                  <span className="text-sm">
                    Your registration is approved and ready for payment.
                  </span>
                </Row>
              </Section>
              <Text>
                Dear Mr./Ms.{" "}
                <strong>
                  {entry?.player1Entry
                    ? `${entry.player1Entry.lastName}, ${entry.player1Entry.firstName}`
                    : "Placeholder"}
                </strong>
                {hasPlayer2 && (
                  <span>
                    {" "}
                    and{" "}
                    <strong>
                      {entry?.player2Entry?.lastName || "Placeholder"},{" "}
                      {entry?.player2Entry?.firstName || "Placeholder"}
                    </strong>
                  </span>
                )}
                ,
              </Text>
              <Text>
                We are pleased to inform you that your registration for the{" "}
                <strong>{tournament?.name || "Placeholder"}</strong> has been
                successfully approved and is ready for payment.
              </Text>
              <Text>
                To secure your spot in the tournament, please complete your
                payment at your earliest convenience.
              </Text>
              <Section className="bg-white p-3 border border-dashed mb-4 bg-white border-gray-500 rounded text-sm">
                <Row className="flex gap-2">
                  <span className="block">
                    Payment Amount:{" "}
                    <strong className="underline">
                      {" "}
                      {(entryEventAmountDetails?.amount || 9999).toLocaleString(
                        "en-US",
                        {
                          style: "currency",
                          currency: event?.currency || "PHP",
                        },
                      )}
                    </strong>
                  </span>
                  <span className="block">
                    Payment Deadline:{" "}
                    <strong className="underline">
                      {format(
                        endOfDay(
                          entryEventAmountDetails?.deadline || new Date(),
                        ),
                        "PPPppp",
                      )}
                    </strong>
                  </span>
                  <span className="block">
                    Type:{" "}
                    {entryEventAmountDetails?.isEarlyBird ? (
                      <span className="text-blue-800">Early Bird Entry</span>
                    ) : (
                      <span className="text-orange-700">Regular Entry</span>
                    )}
                  </span>
                </Row>
                <Hr />
                <span>To proceed with your payment:</span>
                <ul className="list-disc text-sm pl-5 m-0 mt-1">
                  <li>
                    <span>
                      Pay using either of the following payment methods:
                    </span>
                    <ul className="list-disc text-sm pl-5 my-1">
                      {tournament?.banks?.map((bank: any, index: number) => (
                        <li key={index}>
                          <span className="block">
                            <strong>{bank.name}</strong> - {bank.accountNumber}
                          </span>
                        </li>
                      ))}
                      <li>
                        <span className="block">
                          <strong>QRPH Payments</strong> - Please see provided image
                          attachment below.
                        </span>
                      </li>
                    </ul>
                  </li>
                  <li>
                    <span className="block">
                      <span>
                        Kindly upload your proof of payment using the link
                        below. Look for the "Upload Proof of Payment" button.
                      </span>{" "}
                      <Link
                        href={`https://c-one.ph/sports-center/courts/categories?tournament=${tournament?._id}`}
                        className="text-link hover:underline"
                      >
                        Link here! [C-ONE Sports Center]
                      </Link>
                    </span>
                  </li>
                </ul>
              </Section>
              <Text>
                Below are your official registration details for your reference:
              </Text>
              <Section className="bg-white p-3 border border-dashed rounded text-sm">
                <Row>
                  Entry Number:{" "}
                  <strong>{entry?.entryNumber || "Placeholder"}</strong>
                </Row>
                <Row>
                  Entry Key: <strong>{entry?.entryKey || "Placeholder"}</strong>
                </Row>
                <Row>
                  Tournament:{" "}
                  <strong>{tournament?.name || "Placeholder"}</strong>
                </Row>
                <Row>
                  Event: <strong>{event?.name || "Placeholder"}</strong>
                </Row>
                <Hr />
                <Row>
                  Club Name: <strong>{entry?.club || "Placeholder"}</strong>
                </Row>
                <Row>
                  <Column>
                    Player 1:{" "}
                    <strong>
                      {entry?.player1Entry
                        ? `${entry.player1Entry.lastName}, ${entry.player1Entry.firstName}`
                        : "Placeholder"}
                    </strong>
                  </Column>
                </Row>
                {tournament?.settings?.hasFreeJersey && (
                  <Row>
                    P1 Jersey Size:{" "}
                    <strong>
                      {" "}
                      {entry?.player1Entry?.jerseySize || "Placeholder"}
                    </strong>
                  </Row>
                )}
                {hasPlayer2 && (
                  <>
                    <Row>
                      Player 2:{" "}
                      <strong>
                        {entry?.player2Entry
                          ? `${entry.player2Entry.lastName}, ${entry.player2Entry.firstName}`
                          : "Placeholder"}
                      </strong>
                    </Row>
                    {tournament?.settings?.hasFreeJersey && (
                      <Row>
                        P2 Jersey Size:{" "}
                        <strong>
                          {entry?.player2Entry?.jerseySize || "Placeholder"}
                        </strong>
                      </Row>
                    )}
                  </>
                )}
                <Hr />
                <Row>
                  <Text className="text-center p-0 text">
                    Reference No.<span className="text-red-600">*</span>
                  </Text>
                  <Heading className="text-2xl md:text-3xl font-black text-center text-gray-800 p-0">
                    {entry?.entryNumber || "Placeholder"}_
                    {entry?.entryKey || "Placeholder"}
                  </Heading>
                </Row>
              </Section>
              <Section>
                <Text className="text-left text-slate-500 text-xs ">
                  <span className="text-red-600">*</span> Note: This reference
                  number will be required for payment processing, document
                  uploads, and tracking your registration status.
                </Text>
              </Section>
              <Section className="bg-white p-3 border border-dashed bg-white border-gray-500 rounded text-sm">
                <span>To check your registration status:</span>
                <ul className="list-disc text-sm pl-5 m-0 mt-1">
                  <li>
                    Visit our official page:{" "}
                    <Link
                      href="https://c-one.ph/sports-center/courts"
                      className="text-link hover:underline"
                    >
                      C-ONE Sports Center
                    </Link>
                  </li>
                  <li>
                    Click on <strong>Check My Registration Status</strong>.
                  </li>
                  <li>
                    Enter your <strong>Reference Number</strong>, as shown
                    above.
                  </li>
                  <li>
                    Click <strong>Submit</strong> to view your status.
                  </li>
                </ul>
              </Section>
              <Section>
                <Text>
                  Questions or need help? Contact our team. We’re committed to
                  quick support and a smooth {tournament?.name || "Placeholder"}{" "}
                  experience.
                </Text>
                <Text>
                  Thanks for registering for {tournament?.name || "Placeholder"}
                  . See you on the court!
                </Text>
              </Section>
              <Section>
                <Row>
                  <span className="text-sm font-medium">Best regards,</span>
                </Row>
                <Row>
                  <span className="text-sm font-bold">
                    {tournament?.name || "Placeholder"} Team
                  </span>{" "}
                  🏸
                </Row>
              </Section>
              <Hr />
              <Section className="text-center">
                <Img
                  src="https://laundry-job-order.vercel.app/images/c_one_signature.png"
                  alt="C-ONE Badminton Challenge"
                  width="100"
                  className="block mx-auto object-contain drop-shadow-lg my-1.5"
                />
                <Section className="mt-2">
                  <span className="text-[0.65rem] text-slate-500 text-center block">
                    © C-ONE 2026 | C-ONE Sports Center | Zone 1, Kauswagan,
                    Cagayan de Oro City, Misamis Oriental
                  </span>
                  <span className="text-[0.65rem] text-slate-500 text-center block">
                    Confidential: This email may contain privileged information.
                    If you are not the intended recipient, delete it and notify
                    us. Do not copy, share, or use its contents.
                  </span>
                </Section>
              </Section>
            </Section>
          </Container>
        </Body>
      </Html>
    </Tailwind>
  )
}

export default ApprovedEmail
