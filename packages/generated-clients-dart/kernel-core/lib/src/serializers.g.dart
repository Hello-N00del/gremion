// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'serializers.dart';

// **************************************************************************
// BuiltValueGenerator
// **************************************************************************

Serializers _$serializers = (Serializers().toBuilder()
      ..add(AuthzDecision.serializer)
      ..add(AuthzDecisionRequest.serializer)
      ..add(AuthzDecisionRequestResource.serializer)
      ..add(Basis.serializer)
      ..add(BasisKindEnum.serializer)
      ..add(Body.serializer)
      ..add(BodyStateEnum.serializer)
      ..add(BodyTree.serializer)
      ..add(CorrectMembershipRequest.serializer)
      ..add(CreateBody.serializer)
      ..add(CreateOrgUnitRequest.serializer)
      ..add(CreateSeatRequest.serializer)
      ..add(CreateSeatRequestFillModeEnum.serializer)
      ..add(CreateSeatRequestHolderCardinalityEnum.serializer)
      ..add(CreateSeatRequestSeatKindEnum.serializer)
      ..add(CustomerSettings.serializer)
      ..add(CustomerSettingsDefaultLocaleEnum.serializer)
      ..add(CustomerSettingsFormOfAddressEnum.serializer)
      ..add(DerivedGrant.serializer)
      ..add(DerivedGrantOriginKindEnum.serializer)
      ..add(DerivedGrantSource_Enum.serializer)
      ..add(DerivedGrantStateEnum.serializer)
      ..add(EnabledModule.serializer)
      ..add(EnabledModules.serializer)
      ..add(EndMembershipRequest.serializer)
      ..add(EndMembershipRequestEndReasonEnum.serializer)
      ..add(EndTenureRequest.serializer)
      ..add(EndTenureRequestEndReasonEnum.serializer)
      ..add(EndTenuresBulkRequest.serializer)
      ..add(EndTenuresBulkRequestEndReasonEnum.serializer)
      ..add(EnsurePersonRequest.serializer)
      ..add(EnsuredPerson.serializer)
      ..add(EnsuredPersonAccountStateEnum.serializer)
      ..add(Grant.serializer)
      ..add(GrantGrantKindEnum.serializer)
      ..add(GrantGranterKindEnum.serializer)
      ..add(GrantIssueRequest.serializer)
      ..add(GrantIssueRequestGrantKindEnum.serializer)
      ..add(GrantList.serializer)
      ..add(GrantStateEnum.serializer)
      ..add(Health.serializer)
      ..add(InvitePerson.serializer)
      ..add(Membership.serializer)
      ..add(MembershipEndReasonEnum.serializer)
      ..add(MembershipList.serializer)
      ..add(MembershipParticipationKindEnum.serializer)
      ..add(MembershipSource_Enum.serializer)
      ..add(ModuleRuntime.serializer)
      ..add(ModuleRuntimeDatabase.serializer)
      ..add(ModuleRuntimeExport.serializer)
      ..add(ModuleRuntimePlatformServer.serializer)
      ..add(ModuleRuntimeTimedJobsInner.serializer)
      ..add(OrgUnit.serializer)
      ..add(OrgUnitStateEnum.serializer)
      ..add(Person.serializer)
      ..add(PersonAccountStateEnum.serializer)
      ..add(Preference.serializer)
      ..add(PreferenceColourSchemeEnum.serializer)
      ..add(PreferenceDisplayDensityEnum.serializer)
      ..add(PreferenceEffectiveLocaleEnum.serializer)
      ..add(PreferenceLocaleEnum.serializer)
      ..add(PreferencePatch.serializer)
      ..add(PreferencePatchColourSchemeEnum.serializer)
      ..add(PreferencePatchDisplayDensityEnum.serializer)
      ..add(PreferencePatchLocaleEnum.serializer)
      ..add(PreferenceUpdatedByKindEnum.serializer)
      ..add(Problem.serializer)
      ..add(RevokeAllResult.serializer)
      ..add(Role.serializer)
      ..add(RoleCreateRequest.serializer)
      ..add(RoleOriginEnum.serializer)
      ..add(RoleScopeLevelEnum.serializer)
      ..add(RoleStateEnum.serializer)
      ..add(RoleUpdateRequest.serializer)
      ..add(Seat.serializer)
      ..add(SeatFillModeEnum.serializer)
      ..add(SeatHolder.serializer)
      ..add(SeatHolderCardinalityEnum.serializer)
      ..add(SeatList.serializer)
      ..add(SeatSeatKindEnum.serializer)
      ..add(SeatStateEnum.serializer)
      ..add(SeatTenures.serializer)
      ..add(SeatWritten.serializer)
      ..add(StartMembership.serializer)
      ..add(StartMembershipParticipationKindEnum.serializer)
      ..add(StartTenureRequest.serializer)
      ..add(StartTenureRequestSource_Enum.serializer)
      ..add(TenancySelf.serializer)
      ..add(Tenure.serializer)
      ..add(TenureEndReasonEnum.serializer)
      ..add(TenureSource_Enum.serializer)
      ..add(TenuresEnded.serializer)
      ..add(TenuresEndedTenuresInner.serializer)
      ..add(UpdateOrgUnitRequest.serializer)
      ..add(UpdateOrgUnitRequestStateEnum.serializer)
      ..add(UpdateSeatRequest.serializer)
      ..add(Written.serializer)
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(Body)]),
          () => ListBuilder<Body>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(OrgUnit)]),
          () => ListBuilder<OrgUnit>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(EnabledModule)]),
          () => ListBuilder<EnabledModule>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(Grant)]),
          () => ListBuilder<Grant>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(Grant)]),
          () => ListBuilder<Grant>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(DerivedGrant)]),
          () => ListBuilder<DerivedGrant>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(Membership)]),
          () => ListBuilder<Membership>())
      ..addBuilderFactory(
          const FullType(
              BuiltList, const [const FullType(ModuleRuntimeTimedJobsInner)]),
          () => ListBuilder<ModuleRuntimeTimedJobsInner>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(Seat)]),
          () => ListBuilder<Seat>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(SeatHolder)]),
          () => ListBuilder<SeatHolder>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(String)]),
          () => ListBuilder<String>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(String)]),
          () => ListBuilder<String>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(String)]),
          () => ListBuilder<String>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(String)]),
          () => ListBuilder<String>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(String)]),
          () => ListBuilder<String>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(String)]),
          () => ListBuilder<String>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(String)]),
          () => ListBuilder<String>())
      ..addBuilderFactory(
          const FullType(BuiltList, const [const FullType(Tenure)]),
          () => ListBuilder<Tenure>())
      ..addBuilderFactory(
          const FullType(
              BuiltList, const [const FullType(TenuresEndedTenuresInner)]),
          () => ListBuilder<TenuresEndedTenuresInner>()))
    .build();

// ignore_for_file: deprecated_member_use_from_same_package,type=lint
