//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'ensure_person_request.g.dart';

/// EnsurePersonRequest
///
/// Properties:
/// * [idpSubject] 
/// * [displayName] 
/// * [email] 
/// * [orgUnitId] - The committee the person is invited into: the caller then needs idt.invite.send there instead of idt.person.manage customer-wide.
@BuiltValue()
abstract class EnsurePersonRequest implements Built<EnsurePersonRequest, EnsurePersonRequestBuilder> {
  @BuiltValueField(wireName: r'idpSubject')
  String get idpSubject;

  @BuiltValueField(wireName: r'displayName')
  String get displayName;

  @BuiltValueField(wireName: r'email')
  String get email;

  /// The committee the person is invited into: the caller then needs idt.invite.send there instead of idt.person.manage customer-wide.
  @BuiltValueField(wireName: r'orgUnitId')
  String? get orgUnitId;

  EnsurePersonRequest._();

  factory EnsurePersonRequest([void updates(EnsurePersonRequestBuilder b)]) = _$EnsurePersonRequest;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(EnsurePersonRequestBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<EnsurePersonRequest> get serializer => _$EnsurePersonRequestSerializer();
}

class _$EnsurePersonRequestSerializer implements PrimitiveSerializer<EnsurePersonRequest> {
  @override
  final Iterable<Type> types = const [EnsurePersonRequest, _$EnsurePersonRequest];

  @override
  final String wireName = r'EnsurePersonRequest';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    EnsurePersonRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    yield r'idpSubject';
    yield serializers.serialize(
      object.idpSubject,
      specifiedType: const FullType(String),
    );
    yield r'displayName';
    yield serializers.serialize(
      object.displayName,
      specifiedType: const FullType(String),
    );
    yield r'email';
    yield serializers.serialize(
      object.email,
      specifiedType: const FullType(String),
    );
    if (object.orgUnitId != null) {
      yield r'orgUnitId';
      yield serializers.serialize(
        object.orgUnitId,
        specifiedType: const FullType(String),
      );
    }
  }

  @override
  Object serialize(
    Serializers serializers,
    EnsurePersonRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required EnsurePersonRequestBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'idpSubject':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.idpSubject = valueDes;
          break;
        case r'displayName':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.displayName = valueDes;
          break;
        case r'email':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.email = valueDes;
          break;
        case r'orgUnitId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.orgUnitId = valueDes;
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  EnsurePersonRequest deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = EnsurePersonRequestBuilder();
    final serializedList = (serialized as Iterable<Object?>).toList();
    final unhandled = <Object?>[];
    _deserializeProperties(
      serializers,
      serialized,
      specifiedType: specifiedType,
      serializedList: serializedList,
      unhandled: unhandled,
      result: result,
    );
    return result.build();
  }
}

